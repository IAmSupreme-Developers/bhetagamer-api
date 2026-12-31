import { Server as SocketIOServer, Socket } from 'socket.io';
import { v4 as uuidv4 } from 'uuid';
import { attachSessionAuth, requireSession, requireOwnPlayerId } from '@/lib/socket/session-auth';
import { gameStateManager, registerDisconnectForfeitHook, Player, BaseGameData, registerGameDataRevive } from '@/lib/game-engine-multi/GameStateManager';
import { GroupMatchmaker } from '@/lib/game-engine-multi/GroupMatchmakerV2';
import { buildMatchPayload } from '../shared/multi/group-utils';
import { createGameRoom } from '../shared/multi/room-factory';
import { registerBaseHandlers, ownsSeat } from '../shared/multi/socket-base';
import { publicPlayers } from '../shared/multi/seat-guards';
import { startAfkTimer, clearAfkTimer } from '../shared/multi/afk-timers';
import { safeMarkSessionEnded } from '../shared/lifecycle';
import { getMatchConfig } from '../shared/game-configs';
import socketEventbus from '@/lib/socket/eventbus';
import type { HostedSubmitGroupPayload, HostedStartMatchPayload, HostedGetPoolPayload, HostedCreateTicketPayload, HostedAddPlayerPayload, HostedPromoteTicketPayload } from '@/lib/socket/eventbus';
import type { GameType, MatchGroup, MatchPlayer, MatchStartInfo } from '../../gaas/types';
import type { LudoAction as RecordAction } from '@beta-gamer/ludo';
import { registerWebhookRecord } from '../shared/session';
import { registerAbortHook } from '../shared/abort';
import { LudoGameState, startState, rollAction, moveAction, removeAction, migrateLegacyGameData, matchRecordOf } from './actions';
import { LudoAction, LudoAfkLimits, TurnClock, afkFor, legacyLimits, resolveLudoAfk } from './afk';
import { LUDO_RULES, LUDO_COLORS, LudoColor, LudoRules } from './rules';
import { finishingPlaces, resolvePlacesPaid } from './places';
import type { BotBiasMap } from '../shared/bot-bias';

const GAME: GameType = 'ludo';
const AFK_WARN_EVENT  = 'ludo:afk_warning';

/**
 * Per-action turn limits for this room (see afk.ts). The first connected player's session that carries a value wins,
 * same "first socket wins" rule as before: `afkConfig` (the shared platform field) and `gameRules.afk` (Ludo's own,
 * per action). Ludo's own default applies when neither is set, so this no longer reads the shared per-game default.
 */
function resolveRoomLudoAfk(sockets: (Socket | null | undefined)[]): LudoAfkLimits {
  let base: { timeoutMs: number; warnMs: number } | undefined;
  let gameRules: unknown;
  for (const s of sockets) {
    if (!s) continue;
    const session = requireSession(s);
    if (!base && session?.afkConfig) base = session.afkConfig;
    if (gameRules === undefined && session?.gameRules) gameRules = session.gameRules;
  }
  return resolveLudoAfk(base, gameRules);
}

/** The rules this room plays by: the standard ones, plus the places the tenant asked to decide (first connected player's session that carries a value wins). */
function resolveRoomRules(sockets: (Socket | null | undefined)[], playerCount: number): LudoRules {
  let gameRules: unknown;
  for (const s of sockets) {
    if (!s) continue;
    const session = requireSession(s);
    if (gameRules === undefined && session?.gameRules) gameRules = session.gameRules;
  }
  const placesPaid = resolvePlacesPaid(gameRules, playerCount);
  return placesPaid === undefined ? LUDO_RULES : { ...LUDO_RULES, placesPaid };
}

/**
 * Per-player bot difficulty/elo for this room, straight from each socket's
 * own verified session (see session-auth.ts's botSecret check) — nothing
 * to do with the JWT roster. A room with no bots yields {} here, meaning
 * every roll stays plain Math.random() (see dice.ts's chooseDie
 * for the same guarantee from the dice side).
 */
function resolveBotBias(sockets: (Socket | null | undefined)[]): BotBiasMap {
  const bias: BotBiasMap = {};
  for (const s of sockets) {
    if (!s) continue;
    const session = requireSession(s);
    if (session?.isBot) bias[session.playerId] = { difficulty: session.difficulty, elo: session.elo };
  }
  return bias;
}

// ── Animation durations ───────────────────────────────────────────────────────
// Single source of truth — all timings live in LUDO_RULES so variants
// (fast, classic, training) automatically get correct timings.
const ANIM = {
  ROLL:         LUDO_RULES.rollAnimationMs,
  SHOW_NUMBER:  LUDO_RULES.showNumberMs,
  PAWN_MOVE:    LUDO_RULES.pawnMoveMs,
  PAWN_CAPTURE: LUDO_RULES.pawnCaptureMs,
  PAWN_EXIT_BASE: LUDO_RULES.pawnExitBaseMs,
  TURN_HANDOFF: LUDO_RULES.turnHandoffMs,
} as const;

interface LudoGameData extends BaseGameData {
  /** THE game state, in the wire shape clients receive. Every roll/move/removal reads it, runs it through
   *  @beta-gamer/ludo (see actions.ts) and replaces it. There is no engine object: gameData is plain JSON. */
  gameState: LudoGameState;
  /** The rules the room started with. Optional only for rooms persisted before this field existed
   *  (the revive below fills it in); read it through rulesOf(). */
  rules?:    LudoRules;
  /** Resolved once per room by resolveRoomAfkConfig — see that
   *  function's own docstring for why this exists and where it's set.
   *  Non-optional: startGame always sets these; every later
   *  setGameData call for a room mutates its existing gameData rather
   *  than constructing a fresh one, so they stay populated for the
   *  room's whole lifetime. */
  afkTimeoutMs: number;
  afkWarnMs:    number;
  /** Per-action limits (roll, move), resolved once per room by resolveRoomLudoAfk. Optional only for rooms persisted
   *  before this existed: read it through limitsOf(). afkTimeoutMs/afkWarnMs above hold the ROLL pair. */
  afk?:         LudoAfkLimits;
  /** The clock currently running, so a reconnecting or spectating client can resume its countdown. */
  clock?:       TurnClock | null;
  /** Resolved once per room by resolveBotBias — same treatment as
   *  afkTimeoutMs/afkWarnMs above (resolved from sockets at start,
   *  persisted here so a later Redis rehydrate doesn't need live
   *  sockets to reconstruct it). Empty object when no bot is in the
   *  room — every roll then stays plain Math.random(). */
  botBias: BotBiasMap;
  /** How the match started (seat order and colours) and everything that happened in it, in order: what the match record is built
   *  from. Optional only for rooms persisted before this existed. */
  setup?:   { players: string[]; colors: LudoColor[] };
  actions?: RecordAction[];
  /** Set the moment the match has been announced and reported as over (by the game, a resignation, a forfeit or the tenant), so a
   *  timer that fires later cannot announce or report it a second time. */
  reported?: boolean;
}

const rulesOf = (gd: LudoGameData): LudoRules => gd.rules ?? LUDO_RULES;
const limitsOf = (gd: LudoGameData): LudoAfkLimits => gd.afk ?? legacyLimits(gd.afkTimeoutMs, gd.afkWarnMs);

// Redis rehydrate. gameData is now plain JSON (gameState + rules), so there is nothing to rebuild. This only
// migrates a room persisted by the previous version, whose gameData still carried a serialized `engine`
// object: keep the rules it started with (dead.rules, e.g. not necessarily LUDO_RULES) and drop the rest;
// gd.gameState was always kept in sync with it. Registered at module scope, before rehydrateGameState() runs
// (server.ts imports this module first) — see "Rehydration revive registry" in GameStateManager.ts.
registerGameDataRevive(GAME, (gameData) => migrateLegacyGameData(gameData));

function generateRoomCode(): string {
  return Math.random().toString(36).substring(2, 8).toUpperCase();
}

export const initializeLudoHandlers = (io: SocketIOServer) => {
  const ns = io.of(`/${GAME}`);
  attachSessionAuth(ns); // reject handshake before any game:* event can fire

  // What the tenant is sent when a match ends: every roll, move and removal in order, the setup, the final state and the rules version.
  registerWebhookRecord(GAME, (room) => matchRecordOf(room.gameData as unknown as LudoGameData));

  // ── Game over ──────────────────────────────────────────────────────────────
  const emitGameOver = (roomId: string, winner: string | undefined, reason: string) => {
    // A match is over once. The winning move ends the game from a timer (after its animation), and the tenant can also stop a
    // match meanwhile: whichever comes second must not announce or report it again. (Not "is the room finished?": a resignation
    // finishes the room BEFORE it calls this, and still has to be announced and reported.)
    const live = gameStateManager.getRoom(roomId)?.gameData as LudoGameData | undefined;
    if (live?.reported) return;
    if (live) live.reported = true;
    clearAfkTimer(roomId);
    gameStateManager.endGame(roomId, winner);
    const room = gameStateManager.getRoom(roomId);
    const gd   = room?.gameData as LudoGameData | undefined;
    ns.to(roomId).emit('game:over', {
      winner,
      winners: gd?.gameState.winners ?? [],
      reason,
    });
    safeMarkSessionEnded(roomId, GAME, winner, reason, undefined, finishingPlaces(winner, gd?.gameState.winners));
  };

  // ── AFK forfeit ────────────────────────────────────────────────────────────
  // A player who disconnects gets 60s to come back (the room is paused meanwhile). If they don't, GameStateManager ends
  // the game and reports the result to the tenant itself (settling any stake) — but it has no way to reach a live socket.
  // This is the piece that was missing everywhere except pool: telling the surviving player(s) their opponent is gone, so
  // they (or a bot in their seat) aren't left sitting on a room that GameStateManager deletes five seconds later. Deliberately
  // NOT calling emitGameOver/endGame/safeMarkSessionEnded here — GameStateManager already did all three before this fires;
  // this only clears the timer and broadcasts.
  registerDisconnectForfeitHook(GAME, (roomId, winner) => {
    clearAfkTimer(roomId);
    // A single-winner array, not the full engine result: the engine's own win-check never ran for a forfeit, so
    // "winners" here is exactly what's known to be true (the survivor), not a guess at anything richer.
    ns.to(roomId).emit('game:over', { winner, winners: winner ? [winner] : [], reason: 'disconnect' });
  });

  // The tenant stopped this match (POST /v1/rooms/:roomId/abort). No winner. The players are told with `game:over`, which carries
  // `reason: 'cancelled'` plus the tenant's own text as `abortReason`; the tenant's `game.ended` webhook carries the same text in
  // result.finalState. Timers that are still pending (animation hand-offs, the winning move's delayed game over) find the match
  // already reported and do nothing.
  registerAbortHook(GAME, (roomId, { reason }) => {
    const live = gameStateManager.getRoom(roomId)?.gameData as LudoGameData | undefined;
    if (live?.reported) return;
    if (live) live.reported = true;
    clearAfkTimer(roomId);
    gameStateManager.endGame(roomId, undefined);
    ns.to(roomId).emit('game:over', { winner: undefined, winners: [], reason: 'cancelled', abortReason: reason });
    safeMarkSessionEnded(roomId, GAME, undefined, 'cancelled', { abortReason: reason, abortedBy: 'tenant' });
  });

  /**
   * The GAME's half of a seat leaving the match (an inactivity forfeit, or a resignation): the room's half is
   * gameStateManager.handlePlayerQuit, done before this by the caller.
   *
   * 🐛 handlePlayerQuit only touches room-level bookkeeping (room.players/room.currentTurn) — the game state keeps its OWN
   * players/currentTurn that every roll/move actually reads from. Without also removing the player from it here, the game keeps
   * the player in rotation forever (nobody ever moves on their behalf again), so the next real player's rolls get rejected as
   * "Not your turn" and they'd get wrongly AFK'd too. A resignation used to skip this step.
   */
  const dropSeatFromGame = (roomId: string, loserId: string, reason: 'afk_timeout' | 'resignation') => {
    const room = gameStateManager.getRoom(roomId);
    if (!room) return;
    const gd = room.gameData as LudoGameData;
    const removed = removeAction(gd.gameState, loserId, rulesOf(gd));
    if (!removed.ok) {
      // Unreachable unless the stored state is corrupt; end the game cleanly rather than leave it stuck.
      emitGameOver(roomId, undefined, reason);
      return;
    }
    gd.gameState = removed.state;
    (gd.actions ??= []).push({ type: 'remove', playerId: loserId });
    gameStateManager.setTurn(roomId, gd.gameState.currentTurn);

    ns.to(roomId).emit('ludo:player_forfeited', {
      playerId: loserId, reason, state: gd.gameState,
    });

    // Re-arm the clock for whoever's turn it now is — nothing else will, since no move event fired to trigger the usual
    // restart. A forfeit always removes the player on turn, so it is a roll; a resignation can come from anyone, and the player
    // on turn may be halfway through (die rolled, token not yet moved).
    armClock(roomId, gd, gd.gameState.rolled ? 'move' : 'roll');
  };

  const onAfkForfeit = (roomId: string, loserId: string) => {
    // The match goes on while two or more groups (sides) are still in it; with one group left that group has won.
    if (gameStateManager.groupsRemaining(roomId, loserId) <= 1) {
      const rest = gameStateManager.getRoom(roomId)?.players.filter(p => p.id !== loserId) ?? [];
      emitGameOver(roomId, rest[0]?.id, 'afk_timeout');
      return;
    }
    gameStateManager.handlePlayerQuit(loserId);
    dropSeatFromGame(roomId, loserId, 'afk_timeout');
  };

  /**
   * (Re)starts the AFK clock for whoever's turn it is, for ONE kind of action, and tells every client when it runs out.
   * The limit is that action's own (afk.ts), and `ludo:turn_clock` carries a server deadline so clients can count down
   * by themselves instead of waiting for the late warning event (which stays as the fallback). The server is the only
   * authority: the clients just display. Every place that hands the turn on goes through here.
   */
  function armClock(roomId: string, gd: LudoGameData, action: LudoAction): void {
    if (!gd.afkTimeoutEnabled) return;
    const room = gameStateManager.getRoom(roomId);
    if (!room || room.state !== 'playing') return;
    const limit = afkFor(limitsOf(gd), action);
    const now   = Date.now(); // taken before the timer starts, so the announced deadline is never later than the real one
    clearAfkTimer(roomId);
    startAfkTimer(roomId, ns, AFK_WARN_EVENT, onAfkForfeit, limit);
    const clock: TurnClock = { playerId: room.players[room.currentTurn]?.id ?? '', action, timeoutMs: limit.timeoutMs, warnMs: limit.warnMs, deadline: now + limit.timeoutMs };
    gd.clock = clock;
    gameStateManager.setGameData(roomId, gd);
    ns.to(roomId).emit('ludo:turn_clock', { ...clock, serverNow: now });
  }

  // ── Start game ─────────────────────────────────────────────────────────────
  const startGame = ({ players, sockets, sessionId, afkTimeoutEnabled, groups, matchGroups, matchInfo }: {
    players: Player[]; sockets: (Socket | null)[]; sessionId?: string;
    afkTimeoutEnabled: boolean; groups?: string[][]; matchGroups?: MatchGroup[]; matchInfo?: MatchStartInfo;
  }) => {
    const colors = LUDO_COLORS.slice(0, players.length) as LudoColor[];
    players.forEach((p, i) => { p.color = colors[i]; });

    const botBias   = resolveBotBias(sockets);
    const rules     = resolveRoomRules(sockets, players.length);
    const gameState = startState(players.map(p => p.id), colors, rules);
    const afk       = resolveRoomLudoAfk(sockets);
    const startedAt = Date.now(); // the first roll's clock is armed inside createGameRoom: never announce a later deadline than the real one

    const { room } = createGameRoom({
      game: GAME, players, sockets, groups,
      namespace: ns, sessionId,
      initialGameData: { gameState, rules, afkTimeoutEnabled, afkTimeoutMs: afk.rollMs, afkWarnMs: afk.rollWarnMs, afk, botBias, setup: { players: players.map(p => p.id), colors }, actions: [] },
      afk: afkTimeoutEnabled
        ? { event: AFK_WARN_EVENT, enabled: true, onForfeit: onAfkForfeit, config: afkFor(afk, 'roll') }
        : undefined,
      matchGroups,
      matchInfo,
    });

    // The first roll's clock (armed above by createGameRoom), recorded so it can be sent now and on reconnect.
    const clock: TurnClock | null = afkTimeoutEnabled
      ? { playerId: players[0]?.id ?? '', action: 'roll', timeoutMs: afk.rollMs, warnMs: afk.rollWarnMs, deadline: startedAt + afk.rollMs }
      : null;
    const live = gameStateManager.getRoom(room.id);
    if (live) { const gd = live.gameData as LudoGameData; gd.clock = clock; gameStateManager.setGameData(room.id, gd); }

    sockets.forEach((s, i) => {
      s?.emit('game:started', {
        roomId:  room.id,
        players: publicPlayers(room.players),
        color:   colors[i],
        state:   gameState,
        rules,
        afk,
        clock,
        serverNow: Date.now(),
      });
    });

    // Emit initial roll_prompt phase — the client's own roll button
    // handles the rest.
    ns.to(room.id).emit('ludo:phase', { name: 'roll_prompt' });
  };

  // ── Matchmaker ─────────────────────────────────────────────────────────────
  const matchmaker = new GroupMatchmaker(
    (_game: string, matchGroups: MatchGroup[], _config: any, info?: MatchStartInfo) => {
      const { players, sockets, groups } = buildMatchPayload(matchGroups, ns);
      const sessionId = matchGroups[0]?.players[0]?.sessionId ?? matchGroups[1]?.players[0]?.sessionId;
      startGame({ players, sockets, groups, sessionId, afkTimeoutEnabled: true, matchGroups, matchInfo: info });
    },
    ns,
  );

  /**
   * 🌐 REST → live-process bridge for the full hosted lifecycle —
   * mirrors checkers'/tictactoe's/connect4's/fight-arena's/pool's own
   * copy exactly. Ludo previously reached this via shared/multi/
   * matchmaking.ts's registerMatchmakingHandlers — given its own inline
   * copy here now (option (b): ludo gets its own copy, matching every
   * other migrated game, rather than swapping the shared file itself
   * and affecting archery/chess/chkobe before they're actually
   * migrated).
   */
  socketEventbus.subscribe('hosted:submit_group_request', ({ game, tenantId, config, playerIds, callback }: HostedSubmitGroupPayload) => {
    if (game !== GAME) return;
    const players: MatchPlayer[] = playerIds
      .map((pid) => {
        const conn = matchmaker.getConnectedPlayer(pid);
        return conn ? { playerId: pid, socketId: conn.socketId, username: conn.username, rating: 1, sessionId: conn.sessionId } : null;
      })
      .filter((p): p is NonNullable<typeof p> => p !== null);
    if (players.length < config.groupMinSize) { callback(null); return; }
    const group: MatchGroup = { id: uuidv4(), players, rating: 1, createdAt: Date.now() };
    matchmaker.submitGroup(GAME, tenantId, group, config);
    callback({ groupId: group.id, playerCount: players.length });
  });

  socketEventbus.subscribe('hosted:start_match_request', ({ game, tenantId, config, groupIds, callback }: HostedStartMatchPayload) => {
    if (game !== GAME) return;
    const pool = matchmaker.getPool(GAME, tenantId, config);
    const groups = pool.filter((g) => groupIds.includes(g.id));
    if (groups.length < config.minGroups) { callback(null); return; }
    matchmaker.startMatch(GAME, tenantId, groups, config, { origin: 'hosted_rest' });
    callback({ groupCount: groups.length });
  });

  socketEventbus.subscribe('hosted:get_pool_request', ({ game, tenantId, config, callback }: HostedGetPoolPayload) => {
    if (game !== GAME) return;
    callback(matchmaker.getPool(GAME, tenantId, config));
  });

  socketEventbus.subscribe('hosted:create_ticket_request', ({ game, tenantId, config, callback }: HostedCreateTicketPayload) => {
    if (game !== GAME) return;
    callback({ ticketId: matchmaker.createHostedTicket(GAME, tenantId, config) });
  });

  socketEventbus.subscribe('hosted:add_player_request', ({ game, tenantId, config, ticketId, playerId, callback }: HostedAddPlayerPayload) => {
    if (game !== GAME) return;
    callback(matchmaker.addPlayerToHostedTicket(GAME, tenantId, ticketId, playerId, config));
  });

  socketEventbus.subscribe('hosted:promote_ticket_request', ({ game, tenantId, config, ticketId, callback }: HostedPromoteTicketPayload) => {
    if (game !== GAME) return;
    callback(matchmaker.promoteHostedTicket(GAME, tenantId, ticketId, config));
  });

  ns.on('connection', (socket: Socket) => {
    console.log(`[${GAME}] connect ${socket.id}`);
    socket.onAny((event, ...args) => console.log(`[${GAME}] ${socket.id} >> ${event}`, args.length ? args : ''));

    /**
     * 🔌 Registers this connection the instant it authenticates, and
     * writes connect/disconnect history onto the session record — same
     * registry, same fire-and-forget dynamic-import pattern as every
     * other migrated game.
     */
    const connSession = requireSession(socket);
    if (connSession?.playerId) {
      matchmaker.registerConnection(connSession.playerId, socket.id, connSession.displayName ?? connSession.playerId, connSession.sessionId);
      import('../../gaas/service').then(({ updatePlayerConnectionInfo }) =>
        updatePlayerConnectionInfo(connSession.sessionId, GAME, connSession.playerId, {
          socketId: socket.id, connectedAt: Date.now(),
        })
      ).catch(() => {});
      socket.on('disconnect', () => {
        matchmaker.unregisterConnection(connSession.playerId);
        import('../../gaas/service').then(({ updatePlayerConnectionInfo }) =>
          updatePlayerConnectionInfo(connSession.sessionId, GAME, connSession.playerId, {
            disconnectedAt: Date.now(),
          })
        ).catch(() => {});
      });
    }

    // ── Private room: host creates ─────────────────────────────────────────
    socket.on('private:create', async (data: {
      username: string; playerId?: string; elo?: number;
      afkTimeoutEnabled?: boolean; sessionId?: string;
    }) => {
      const config = getMatchConfig(GAME);
      let tenantId: string | undefined;
      let mode: 'live' | 'test' | 'training' | undefined;
      if (data.sessionId) {
        try {
          const { getSessionById } = await import('../../gaas/service');
          const session = await getSessionById(data.sessionId, GAME);
          if (session) { tenantId = session.tenantId; mode = session.mode; }
        } catch {}
      }
      if (data.playerId && !requireOwnPlayerId(socket, data.playerId)) return;
      const playerId = data.playerId || uuidv4();
      const player: Player = { id: playerId, socketId: socket.id, username: data.username, elo: data.elo ?? 1200 };
      const roomCode = generateRoomCode();
      const room = gameStateManager.createPrivateRoom(GAME, config.maxGroups, player, roomCode, tenantId, mode);
      socket.join(room.id);
      socket.emit('private:created', { roomId: room.id, roomCode, playerId });
    });

    // ── Hosted room: host creates ────────────────────────────────────────
    socket.on('hosted:create', async (data: {
      username: string; playerId?: string; elo?: number;
      afkTimeoutEnabled?: boolean; sessionId?: string;
    }) => {
      const config = getMatchConfig(GAME);
      let tenantId: string | undefined;
      let mode: 'live' | 'test' | 'training' | undefined;
      let roomCode = generateRoomCode();
      if (data.sessionId) {
        try {
          const { getSessionById } = await import('../../gaas/service');
          const session = await getSessionById(data.sessionId, GAME);
          if (session) { tenantId = session.tenantId; mode = session.mode; }
          if (session?.roomCode) roomCode = session.roomCode;
        } catch {}
      }
      if (data.playerId && !requireOwnPlayerId(socket, data.playerId)) return;
      const playerId = data.playerId || uuidv4();
      const player: Player = { id: playerId, socketId: socket.id, username: data.username, elo: data.elo ?? 1200 };
      const totalPlayers = config.groupMaxSize * config.maxGroups;
      const room = gameStateManager.createPrivateRoom(GAME, totalPlayers, player, roomCode, tenantId, mode, 'hosted');
      socket.join(room.id);
      socket.emit('private:created', { roomId: room.id, roomCode, playerId });

      if (data.sessionId) {
        gameStateManager.updateGameState(room.id, { sessionId: data.sessionId });
      }
    });

    // ── Private room: guest joins by code ──────────────────────────────────
    socket.on('private:join', async (data: {
      username: string; playerId?: string; elo?: number;
      roomCode: string; afkTimeoutEnabled?: boolean; sessionId?: string;
    }) => {
      const config = getMatchConfig(GAME);
      let joinerTenantId: string | undefined;
      let joinerMode: 'live' | 'test' | 'training' | undefined;
      if (data.sessionId) {
        try {
          const { getSessionById } = await import('../../gaas/service');
          const session = await getSessionById(data.sessionId, GAME);
          if (session) { joinerTenantId = session.tenantId; joinerMode = session.mode; }
        } catch {}
      }

      const room = gameStateManager.getRoomByCode(data.roomCode, joinerTenantId);
      if (!room) { socket.emit('error', { message: 'Room not found', code: 'ROOM_NOT_FOUND' }); return; }
      if (room.gameType !== GAME) { socket.emit('error', { message: 'Wrong game', code: 'WRONG_GAME' }); return; }
      if (room.state !== 'waiting') { socket.emit('error', { message: 'Room already started', code: 'ROOM_STARTED' }); return; }
      if (room.players.length >= (config?.maxGroups ?? 2)) { socket.emit('error', { message: 'Room is full', code: 'ROOM_FULL' }); return; }

      if (room.tenantId && joinerTenantId && room.mode) {
        if (room.mode !== joinerMode) {
          socket.emit('error', { message: 'Session mode mismatch', code: 'MODE_MISMATCH' }); return;
        }
        if (room.mode !== 'training' && room.tenantId !== joinerTenantId) {
          socket.emit('error', { message: 'Room belongs to a different tenant', code: 'TENANT_MISMATCH' }); return;
        }
      }

      if (data.playerId && !requireOwnPlayerId(socket, data.playerId)) return;
      const playerId = data.playerId || uuidv4();
      const player: Player = { id: playerId, socketId: socket.id, username: data.username, elo: data.elo ?? 1200 };
      gameStateManager.addPlayerToRoom(room.id, player);
      socket.join(room.id);

      ns.to(room.id).emit('private:player_joined', { playerId, username: data.username, playerCount: room.players.length });

      if (room.players.length === config.maxGroups) {
        const sockets = room.players.map(p => (p.socketId === socket.id ? socket : ns.sockets.get(p.socketId)) ?? null);
        startGame({ players: room.players, sockets, sessionId: data.sessionId, afkTimeoutEnabled: data.afkTimeoutEnabled !== false });
      }
    });

    // ── Matchmaking: join queue ──────────────────────────────────────────
    socket.on('matchmaking:join', async (data: {
      username: string; playerId?: string; elo?: number;
      afkTimeoutEnabled?: boolean; sessionId?: string;
    }) => {
      const config = getMatchConfig(GAME);
      if (data.playerId && !requireOwnPlayerId(socket, data.playerId)) return;
      const playerId = data.playerId || uuidv4();
      matchmaker.registerConnection(playerId, socket.id, data.username, data.sessionId);

      let tenantId = '__no_session__';
      if (data.sessionId) {
        try {
          const { getSessionById } = await import('../../gaas/service');
          const session = await getSessionById(data.sessionId, GAME);
          if (session?.status === 'ended')  { socket.emit('error', { message: 'Session already ended',  code: 'SESSION_ENDED'  }); return; }
          if (session?.status === 'active') { socket.emit('error', { message: 'Session already active', code: 'SESSION_ACTIVE' }); return; }
          if (session?.tenantId) tenantId = session.tenantId;
        } catch {}
      }

      const matchPlayer: MatchPlayer = {
        playerId, socketId: socket.id, username: data.username, rating: 1, sessionId: data.sessionId,
      };
      matchmaker.joinQueue(GAME, tenantId, matchPlayer, config);
    });

    socket.on('matchmaking:leave', (data: { playerId: string }) => {
      if (!requireOwnPlayerId(socket, data.playerId)) return;
      const existingRoom = gameStateManager.getRoomByPlayerId(data.playerId);
      if (existingRoom?.state === 'playing') { socket.emit('matchmaking:already_started', { roomId: existingRoom.id }); return; }
      matchmaker.leaveQueue(GAME, data.playerId);
    });

    socket.on('matchmaking:join_group', async (data: {
      username: string; playerId: string; sessionId?: string; groupId: string;
      elo?: number;
    }) => {
      if (!requireOwnPlayerId(socket, data.playerId)) return;
      const config = getMatchConfig(GAME);
      const playerId = data.playerId;

      let tenantId = '__no_session__';
      if (data.sessionId) {
        try {
          const { getSessionById } = await import('../../gaas/service');
          const session = await getSessionById(data.sessionId, GAME);
          if (session?.tenantId) tenantId = session.tenantId;
        } catch {}
      }

      const player: MatchPlayer = {
        playerId, socketId: socket.id, username: data.username, rating: 1, sessionId: data.sessionId,
      };
      matchmaker.joinQueue(GAME, tenantId, player, config, data.groupId);
    });

    // ── Tenant hooks ─────────────────────────────────────────────────────
    /**
     * ⚠️ USE AT YOUR OWN RISK. Supported, not deprecated, but these two events trust the client. The ids in `playerIds` are
     * NOT compared with the caller, so any connected player can name any other connected, free player into a match. Players
     * already in a room, the public queue or a hosted group are refused (see GroupMatchmaker.busyReason). With a live backend,
     * prefer the REST routes: the API key proves who is asking. A match started this way says so in its `match.started`
     * webhook (`origin: 'hosted_socket'`, `initiatedBy`), and the tenant can stop it with POST /v1/rooms/:roomId/abort.
     */
    socket.on('hosted:submit_group', (data: { playerIds: string[] }) => {
      const config = getMatchConfig(GAME);
      const tenantId = requireSession(socket)?.tenantId ?? '__no_session__';

      const players: MatchPlayer[] = data.playerIds
        .map((pid) => {
          const conn = matchmaker.getConnectedPlayer(pid);
          return conn ? { playerId: pid, socketId: conn.socketId, username: conn.username, rating: 1, sessionId: conn.sessionId } : null;
        })
        .filter((p): p is NonNullable<typeof p> => p !== null);

      if (players.length < config.groupMinSize) {
        socket.emit('error', { message: 'Not enough valid players for group', code: 'INVALID_GROUP' });
        return;
      }

      const group: MatchGroup = { id: uuidv4(), players, rating: 1, createdAt: Date.now() };
      matchmaker.submitGroup(GAME, tenantId, group, config);
      socket.emit('hosted:group_submitted', { groupId: group.id, playerCount: players.length });
    });

    socket.on('hosted:start_match', (data: { groupIds: string[] }) => {
      const config = getMatchConfig(GAME);
      const session = requireSession(socket);
      const tenantId = session?.tenantId ?? '__no_session__';
      const pool = matchmaker.getPool(GAME, tenantId, config);
      const groups = pool.filter(g => data.groupIds.includes(g.id));
      if (groups.length < config.minGroups) {
        socket.emit('error', { message: 'Not enough groups to start match', code: 'NOT_ENOUGH_GROUPS' });
        return;
      }
      matchmaker.startMatch(GAME, tenantId, groups, config, {
        origin: 'hosted_socket',
        ...(session?.playerId ? { initiatedBy: { playerId: session.playerId, sessionId: session.sessionId } } : {}),
      });
      socket.emit('hosted:match_started', { groupCount: groups.length });
    });

    socket.on('hosted:rebalance_pool', () => {
      const config = getMatchConfig(GAME);
      const tenantId = requireSession(socket)?.tenantId ?? '__no_session__';
      const result = matchmaker.rebalanceHostedPool(GAME, tenantId, config);
      if (!result) {
        socket.emit('error', { message: 'Not enough staged players to form a valid match', code: 'INSUFFICIENT_PLAYERS' });
        return;
      }
      socket.emit('hosted:pool_rebalanced', { groups: result });
    });

    // ── ludo:roll ─────────────────────────────────────────────────────────────
    socket.on('ludo:roll', (data: { roomId: string; playerId: string }) => {
      const room = gameStateManager.getRoom(data.roomId);
      if (!room || room.state !== 'playing') {
        socket.emit('error', { message: 'Game not in progress' }); return;
      }

      const gd     = room.gameData as LudoGameData;
      if (!ownsSeat(socket, room, data.playerId)) { socket.emit('error', { message: 'Not your seat' }); return; }
      const rolled = rollAction(gd.gameState, data.playerId, rulesOf(gd), gd.botBias);
      if (!rolled.ok) { socket.emit('error', { message: rolled.error }); return; }
      const result = rolled.state;

      const rolledDice = result.dice ?? (result.lastEvent?.type === 'rolled' ? result.lastEvent.dice : null);
      if (rolledDice !== null) (gd.actions ??= []).push({ type: 'roll', playerId: data.playerId, dice: rolledDice });
      gd.gameState = result;
      gameStateManager.setGameData(data.roomId, gd);
      // 🐛 room.currentTurn otherwise never moves off its initial 0 for
      // this game (nothing else here calls switchTurn/setTurn) — and
      // afk-timers.ts picks its target via room.players[room.currentTurn],
      // so without this every AFK timer past the first turn would watch
      // whoever's in seat 0 instead of whoever's turn it actually is.
      gameStateManager.setTurn(data.roomId, gd.gameState.currentTurn);

      ns.to(data.roomId).emit('ludo:phase', { name: 'roll_animation' });
      ns.to(data.roomId).emit('ludo:rolled', {
        playerId: data.playerId, dice: rolledDice, state: gd.gameState,
      });

      if (result.movableTokens.length === 0) {
        // No tokens to move — the turn passes after the roll animation.
        //
        // 🐛 The AFK clock must be re-armed for the player who acts NEXT. It used to be left running from whenever it
        // was last started: with every token in base, every non-6 roll lands here, so nobody ever restarted it and
        // startAfkTimer's captured "active player" (seat 0 at game start) was forfeited ~15 s after the game began,
        // however quickly the turns went. Same shape as ludo:move: stop the roller's clock now, start the next
        // player's once the animation has finished and the roll prompt is shown.
        clearAfkTimer(data.roomId);
        const rolledState = gd.gameState;
        setTimeout(() => {
          ns.to(data.roomId).emit('ludo:phase', { name: 'roll_prompt' });
          // Only if nothing happened meanwhile (a faster roll, move or forfeit re-armed the clock itself) and the game goes on.
          if (gd.gameState === rolledState && !rolledState.gameOver) armClock(data.roomId, gd, 'roll');
        }, ANIM.ROLL + ANIM.SHOW_NUMBER);
      } else {
        // Delay choose_pawn until roll animation + show_number completes
        setTimeout(() => {
          ns.to(data.roomId).emit('ludo:phase', { name: 'choose_pawn' });
        }, ANIM.ROLL + ANIM.SHOW_NUMBER);

        // They now have to MOVE: that action's own limit.
        armClock(data.roomId, gd, 'move');
      }

      if (result.gameOver) emitGameOver(data.roomId, result.winners[0], 'game_over');
    });

    // ── ludo:move ─────────────────────────────────────────────────────────────
    socket.on('ludo:move', (data: { roomId: string; playerId: string; tokenId: string }) => {
      const room = gameStateManager.getRoom(data.roomId);
      if (!room || room.state !== 'playing') {
        socket.emit('error', { message: 'Game not in progress' }); return;
      }

      const gd     = room.gameData as LudoGameData;
      console.log(`[ludo:move] PRE-MOVE state: rolled=${gd.gameState.rolled}, dice=${gd.gameState.dice}, movable=${JSON.stringify(gd.gameState.movableTokens)}, currentTurn=${gd.gameState.currentTurn}`);
      if (!ownsSeat(socket, room, data.playerId)) { socket.emit('error', { message: 'Not your seat' }); return; }
      const moved = moveAction(gd.gameState, data.playerId, data.tokenId, rulesOf(gd));
      if (!moved.ok) {
        console.log(`[ludo:move] rejected: ${moved.error} (rolled=${gd.gameState.rolled}, dice=${gd.gameState.dice}, movable=${JSON.stringify(gd.gameState.movableTokens)})`);
        socket.emit('error', { message: moved.error }); return;
      }
      const result = moved.state;

      console.log(`[ludo:move] token=${data.tokenId} result positions:`,
        result.players.flatMap((p: any) => p.tokens.map((t: any) => `${t.id}:${t.position}`))
      );

      (gd.actions ??= []).push({ type: 'move', playerId: data.playerId, tokenId: data.tokenId });
      gd.gameState = result;
      gameStateManager.setGameData(data.roomId, gd);
      gameStateManager.setTurn(data.roomId, gd.gameState.currentTurn); // see ludo:roll for why

      const hasCapture = result.lastEvent?.type === 'captured';

      ns.to(data.roomId).emit('ludo:phase', { name: 'pawn_animate' });
      ns.to(data.roomId).emit('ludo:moved', {
        playerId: data.playerId, tokenId: data.tokenId,
        state: gd.gameState, hasCapture,
      });

      clearAfkTimer(data.roomId);

      if (result.gameOver) {
        setTimeout(() => emitGameOver(data.roomId, result.winners[0], 'game_over'), ANIM.PAWN_MOVE);
        return;
      }

      // Wait for all animations that played before handing off to next player
      const moveDelay    = ANIM.PAWN_MOVE;
      const captureDelay = hasCapture ? ANIM.PAWN_CAPTURE : 0;
      const totalDelay   = moveDelay + captureDelay + ANIM.TURN_HANDOFF;

      const movedState = gd.gameState;
      setTimeout(() => {
        ns.to(data.roomId).emit('ludo:phase', { name: 'roll_prompt' });
        // The next player's ROLL clock, unless something faster already took the turn on (that action re-armed it).
        if (gd.gameState === movedState) armClock(data.roomId, gd, 'roll');
      }, totalDelay);
    });

    registerBaseHandlers(socket, ns, GAME, emitGameOver, (_s, room) => {
      const p = room.players.find((p: Player) => p.socketId === _s.id);
      const gd = room.gameData as LudoGameData;
      // state + rules mirror game:started, so a client that dropped and came
      // back can rebuild the board from this alone (see LUDO_TENANT_INTEGRATION.md).
      return { color: p?.color, state: gd.gameState, rules: rulesOf(gd), afk: limitsOf(gd), clock: gd.clock ?? null, serverNow: Date.now() };
    }, (socketId) => matchmaker.leaveQueueBySocketId(GAME, socketId), (room) => {
      const gd = room.gameData as LudoGameData;
      return { state: gd.gameState, rules: rulesOf(gd), afk: limitsOf(gd), clock: gd.clock ?? null, serverNow: Date.now() };
    }, {
      onSeatLeft: (roomId, playerId) => dropSeatFromGame(roomId, playerId, 'resignation'),
      holdsPlace: (roomId, playerId) => ((gameStateManager.getRoom(roomId)?.gameData as LudoGameData | undefined)?.gameState.winners ?? []).includes(playerId),
    });
  });
};