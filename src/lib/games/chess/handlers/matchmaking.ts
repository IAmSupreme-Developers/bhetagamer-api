import { Chess } from 'chess.js';
import { Socket, Namespace } from 'socket.io';
import { v4 as uuidv4 } from 'uuid';
import { isAuthorizedPlayer, requireOwnPlayerId } from '@/lib/socket/session-auth';
import { gameStateManager, Player } from '@/lib/game-engine-multi/GameStateManager';
import { GroupMatchmaker } from '@/lib/game-engine-multi/GroupMatchmakerV2';
import { groupsFromPlayers } from '../../../games/shared/multi/group-utils';
import { publicPlayers } from '../../shared/multi/seat-guards';
import { getMatchConfig } from '../../shared/game-configs';
import type { MatchConfig, MatchGroup, MatchStartInfo } from '@/lib/gaas/types';
import { RULES_VERSION } from '@beta-gamer/chess';
import { startMoveTimer } from '../timers';
import { resolveRoomChessConfig } from '../config';
import type { ChessGameData } from '../types';

const DEFAULT_ELO = 1200;

// Chess's matchmaking numbers are the platform's own entry for chess (shared/game-configs.ts): a second copy here could drift from what chess seats.
export const CHESS_MATCH_CONFIG: MatchConfig = getMatchConfig('chess');

export function startPvPGame(
  socket: Socket,
  player: Player,
  p2: Player,
  opponentSocket: Socket | null,
  sessionId: string | undefined,
  afkTimeoutEnabled: boolean,
  namespace: Namespace,
  groups?: string[][],
  matchGroups?: MatchGroup[],
  matchInfo?: MatchStartInfo,
): void {
  const room = gameStateManager.createRoom('chess', player);
  gameStateManager.addPlayerToRoom(room.id, p2);

  // Wire the nested group structure — chess is always [[p1], [p2]]
  const resolvedGroups = groups ?? groupsFromPlayers([player, p2]);
  gameStateManager.setGroups(room.id, resolvedGroups);

  // Every participant's sessionId, keyed by playerId — chess doesn't go
  // through room-factory.ts's createGameRoom (its own bespoke path), so
  // this mirrors that helper's own logic directly rather than sharing
  // code across a fairly different room-setup shape. Needed because
  // gameData.sessionId below is a single, arbitrarily-picked value (see
  // chess/socket-handlers.ts's onMatchFound) — for a hosted match where
  // each player mints their OWN session, that's not enough to report
  // both participants on match.started/game.ended.
  const playerSessionIds: Record<string, string> = {};
  if (matchGroups) {
    for (const g of matchGroups) for (const p of g.players) if (p.sessionId) playerSessionIds[p.playerId] = p.sessionId;
  }

  // The clock and the AFK limits of THIS match: the tenant's gameRules / afkConfig, bounded, else the numbers chess has always used.
  const config = resolveRoomChessConfig([socket, opponentSocket]);

  const chess = new Chess();
  const gameData: ChessGameData = {
    fen: chess.fen(), pgn: chess.pgn(),
    isCheck: false, isCheckmate: false, isDraw: false, isStalemate: false,
    playerTimers: { [player.id]: config.initialMs, [p2.id]: config.initialMs },
    lastMoveTime: Date.now(), afkTimeoutEnabled, sessionId,
    config, autoMoves: {}, setup: { players: [player.id, p2.id], config }, actions: [],
    ...(Object.keys(playerSessionIds).length ? { playerSessionIds } : {}),
  };
  gameStateManager.updateGameState(room.id, gameData);

  socket.join(room.id);
  opponentSocket?.join(room.id);

  const base = { roomId: room.id, players: publicPlayers(room.players), fen: chess.fen(), currentTurn: room.currentTurn, playerTimers: gameData.playerTimers, afkTimeoutEnabled, afkTimeoutSeconds: Math.round(config.afkTimeoutMs / 1000), rulesVersion: RULES_VERSION, config };
  socket.emit('game:started', { ...base, playerId: player.id, color: 'white' });
  opponentSocket?.emit('game:started', { ...base, playerId: p2.id, color: 'black' });

  if (sessionId) {
    import('../../../gaas/service').then(({ activateSession }) => activateSession(sessionId, 'chess')).catch((err) => console.error('[chess] activateSession failed:', err));
  }

  // match.started webhook — fire-and-forget, mirrors room-factory.ts's
  // own copy of this same dispatch for every other game.
  const anySessionId = Object.values(playerSessionIds)[0];
  if (anySessionId && matchGroups) {
    import('../../../gaas/events').then(({ dispatchWebhook }) => dispatchWebhook({
      sessionId: anySessionId,
      game: 'chess',
      event: 'match.started',
      extra: {
        matchId: room.id,
        startedAt: new Date(room.createdAt).toISOString(),
        sessionIds: Object.values(playerSessionIds),
        // how the match was started: lets the tenant tell its own matches from ones somebody else started (see POST /v1/rooms/:roomId/abort)
        ...(matchInfo ? { origin: matchInfo.origin } : {}),
        ...(matchInfo?.initiatedBy ? { initiatedBy: matchInfo.initiatedBy } : {}),
        groups: matchGroups.map(g => ({
          groupId: g.id,
          players: g.players.map(p => ({ playerId: p.playerId, sessionId: p.sessionId, displayName: p.username })),
        })),
      },
    })).catch(() => {});
  }

  startMoveTimer(room.id, namespace);
}

export function registerMatchmakingHandlers(
  socket: Socket,
  namespace: Namespace,
  matchmaker: GroupMatchmaker,
): void {

  socket.on('matchmaking:join', async (data: {
    username: string;
    playerId?: string;
    elo?: number;
    afkTimeoutEnabled?: boolean;
    sessionId?: string;
  }) => {
    // socket.data.session is guaranteed set here — attachSessionAuth() on the
    // namespace already rejected the handshake for any connection without a
    // valid, chess-scoped session token. What was missing was checking the
    // claimed playerId against it before letting it into the queue.
    const claimedId = data.playerId;
    if (claimedId && !isAuthorizedPlayer(socket, claimedId)) {
      socket.emit('error', { message: 'playerId not recognized for this session', code: 'PLAYER_NOT_IN_SESSION' });
      return;
    }
    const playerId = claimedId || uuidv4();
    const elo = data.elo || DEFAULT_ELO;
    const afkTimeoutEnabled = data.afkTimeoutEnabled !== false;

    const staleRoom = gameStateManager.getRoomByPlayerId(playerId);
    if (staleRoom && staleRoom.state !== 'playing') {
      import('../timers').then(({ clearMoveTimer }) => clearMoveTimer(staleRoom.id)).catch((err) => console.error('[chess] clearMoveTimer failed:', err));
      gameStateManager.deleteRoom(staleRoom.id);
    }

    // Real tenant isolation, not just a game/config partition — see
    // GroupMatchmaker.ts's partitionKey docstring for the full
    // explanation. Falls back to a shared sentinel when no sessionId
    // was provided.
    let tenantId = '__no_session__';

    if (data.sessionId) {
      try {
        const { getSessionById } = await import('../../../gaas/service');
        const session = await getSessionById(data.sessionId, 'chess');
        if (session?.status === 'ended') { socket.emit('error', { message: 'Session already ended', code: 'SESSION_ENDED' }); return; }
        if (session?.status === 'active') { socket.emit('error', { message: 'Session already active', code: 'SESSION_ACTIVE' }); return; }
        if (session?.tenantId) tenantId = session.tenantId;
      } catch { }
    }

    const player: Player = { id: playerId, socketId: socket.id, username: data.username, elo };

    matchmaker.joinQueue('chess', tenantId, {
      playerId,
      socketId: socket.id,
      username: data.username,
      rating: 1,
      sessionId: data.sessionId,
    }, CHESS_MATCH_CONFIG);
  });

  socket.on('matchmaking:leave', (data: { playerId: string }) => {
    if (!requireOwnPlayerId(socket, data.playerId)) return;
    const existingRoom = gameStateManager.getRoomByPlayerId(data.playerId);
    if (existingRoom?.state === 'playing') { socket.emit('matchmaking:already_started', { roomId: existingRoom.id }); return; }
    matchmaker.leaveQueue('chess', data.playerId);
    socket.emit('matchmaking:left');
  });

  socket.on('matchmaking:join_group', async (data: {
    username: string; playerId: string; sessionId?: string; groupId: string;
    elo?: number; afkTimeoutEnabled?: boolean;
  }) => {
    if (!requireOwnPlayerId(socket, data.playerId)) return;
    const playerId = data.playerId;

    let tenantId = '__no_session__';
    if (data.sessionId) {
      try {
        const { getSessionById } = await import('../../../gaas/service');
        const session = await getSessionById(data.sessionId, 'chess');
        if (session?.tenantId) tenantId = session.tenantId;
      } catch { }
    }

    matchmaker.joinQueue('chess', tenantId, {
      playerId,
      socketId: socket.id,
      username: data.username,
      rating: 1,
      sessionId: data.sessionId,
    }, CHESS_MATCH_CONFIG, data.groupId);
  });
}