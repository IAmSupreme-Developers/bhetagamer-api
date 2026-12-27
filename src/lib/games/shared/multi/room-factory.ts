/**
 * room-factory.ts
 *
 * Fix 1 & 2: Shared room creation factory that replaces the copy-pasted
 * startGame/startRoom function in every game socket handler.
 *
 * What this handles (identical across all games):
 *   - createRoom + addPlayerToRoom(s)
 *   - setGroups (nested group structure)
 *   - updateGameState with initial gameData
 *   - socket.join for all player sockets
 *   - safeActivateSession
 *   - startAfkTimer (if afkConfig provided)
 *
 * What each game still owns:
 *   - Building its own initial gameData (engine init, colors, etc.)
 *   - Emitting game:started with game-specific fields
 *   - Defining onAfkForfeit behavior
 *   - Game move handlers
 *
 * Usage:
 *   const room = await createGameRoom({
 *     game: 'connect4',
 *     players,
 *     sockets,
 *     groups,
 *     namespace: ns,
 *     sessionId,
 *     initialGameData: gameData,
 *     afk: { event: 'connect4:afk_warning', enabled, onForfeit, config },
 *   });
 *   // room is ready — emit game:started with game-specific payload
 */

import { Socket, Namespace } from 'socket.io';
import { gameStateManager, Player, GameRoom, BaseGameData } from '../../../game-engine-multi/GameStateManager';
import { groupsFromPlayers } from './group-utils';
import { safeActivateSession } from '../lifecycle';
import { startAfkTimer, AfkConfig } from '../multi/afk-timers';
import type { GameType, MatchGroup, MatchStartInfo } from '../../../gaas/types';

export interface AfkOptions {
  /** Socket event name for AFK warnings, e.g. 'connect4:afk_warning' */
  event: string;
  /** Whether AFK timer is active for this session */
  enabled: boolean;
  /** Called when a player's turn timer expires */
  onForfeit: (roomId: string, loserId: string) => void;
  /** Timer durations */
  config: AfkConfig;
}

export interface CreateGameRoomOptions {
  game: GameType;
  /** Ordered player array — players[0] is the host/first mover */
  players: Player[];
  /** Corresponding socket references (null for bots) */
  sockets: (Socket | null)[];
  /**
   * Nested group structure: Array<Array<playerId>>
   * If omitted, derived from player.groupId stamps via groupsFromPlayers().
   */
  groups?: string[][];
  namespace: Namespace;
  sessionId?: string;
  /** Initial game-specific state. Stored on room.gameData. */
  initialGameData: BaseGameData;
  /** Optional AFK timer config. Omit for games without turn timers. */
  afk?: AfkOptions;
  /**
   * For private rooms — room code string.
   * If provided, createPrivateRoom is used instead of createRoom.
   */
  roomCode?: string;
  tenantId?: string;
  mode?: 'live' | 'test' | 'training';
  matchType?: string;
  /**
   * The pre-room matchmaker groups this room was formed from — the same
   * value every onMatchFound callback already receives as its own
   * parameter, passed straight through. When present, this is what lets
   * createGameRoom fire a `match.started` webhook with the FULL roster
   * (every participant's sessionId, not just whichever one happened to
   * get picked for gameData.sessionId) — see MatchPlayer.sessionId's own
   * docs for why hosted matches specifically need this. Omit for rooms
   * that were never formed by the matchmaker (e.g. bot fallback paths
   * that build players by hand) — match.started simply won't fire for
   * those, same as today.
   */
  matchGroups?: MatchGroup[];
  /**
   * How the match was started (queue, hosted REST, hosted socket) and, for a socket start, who sent it. Added to the
   * `match.started` webhook as `origin` / `initiatedBy` so a tenant can tell a match it asked for from one it did not.
   * Omit it and the webhook simply carries neither field.
   */
  matchInfo?: MatchStartInfo;
}

export interface GameRoomHandle {
  room: GameRoom;
  roomId: string;
}

/**
 * Creates a fully initialized game room.
 * Returns the room handle synchronously after setup.
 * safeActivateSession fires asynchronously in the background.
 */
export function createGameRoom(
  opts: CreateGameRoomOptions,
): GameRoomHandle {
  const {
    game, players, sockets, groups, namespace,
    sessionId, initialGameData, afk, roomCode,
    tenantId, mode, matchType, matchGroups, matchInfo,
  } = opts;

  if (players.length === 0) throw new Error(`[${game}] createGameRoom: players array is empty`);

  // ── 1. Create room ────────────────────────────────────────────────────────
  const room = roomCode
    ? gameStateManager.createPrivateRoom(game, players.length, players[0], roomCode, tenantId, mode, matchType)
    : gameStateManager.createRoom(game, players.length, players[0]);

  for (let i = 1; i < players.length; i++) {
    gameStateManager.addPlayerToRoom(room.id, players[i]);
  }

  // ── 2. Wire nested group structure ────────────────────────────────────────
  const resolvedGroups = groups ?? groupsFromPlayers(players);
  gameStateManager.setGroups(room.id, resolvedGroups);

  // ── 3. Store initial game data (+ every participant's sessionId, keyed
  //      by playerId, for game.ended/player.left to read back later) ───────
  const playerSessionIds: Record<string, string> = {};
  if (matchGroups) {
    for (const g of matchGroups) for (const p of g.players) if (p.sessionId) playerSessionIds[p.playerId] = p.sessionId;
  }
  const dataWithSession = {
    ...(initialGameData as object),
    ...(sessionId ? { sessionId } : {}),
    ...(Object.keys(playerSessionIds).length ? { playerSessionIds } : {}),
  };
  gameStateManager.updateGameState(room.id, dataWithSession);

  // ── 4. Join all player sockets to the room ────────────────────────────────
  sockets.forEach(s => s?.join(room.id));

  // ── 5. Activate session in background (non-blocking) ─────────────────────
  if (sessionId) {
    safeActivateSession(sessionId, game);
  }

  // ── 6. Start AFK timer if configured ─────────────────────────────────────
  if (afk?.enabled) {
    startAfkTimer(room.id, namespace, afk.event, afk.onForfeit, afk.config);
  }

  // ── 7. match.started webhook — fire-and-forget, mirrors every other
  //      dispatchWebhook call site in this codebase (never blocks room
  //      creation on webhook delivery). Resolving the tenant via any ONE
  //      participant's sessionId is safe: the matchmaker's partition key
  //      already guarantees every matched player shares one tenant. ─────
  if (matchGroups) {
    const anySessionId = Object.values(playerSessionIds)[0];
    if (anySessionId) {
      import('../../../gaas/events').then(({ dispatchWebhook }) => dispatchWebhook({
        sessionId: anySessionId,
        game,
        event: 'match.started',
        extra: {
          matchId: room.id,
          startedAt: new Date(room.createdAt).toISOString(),
          sessionIds: Object.values(playerSessionIds),
          ...(matchInfo ? { origin: matchInfo.origin } : {}),
          ...(matchInfo?.initiatedBy ? { initiatedBy: matchInfo.initiatedBy } : {}),
          groups: matchGroups.map(g => ({
            groupId: g.id,
            players: g.players.map(p => ({ playerId: p.playerId, sessionId: p.sessionId, displayName: p.username })),
          })),
        },
      })).catch(() => {});
    }
  }

  return { room, roomId: room.id };
}
