import { Server as SocketIOServer, Socket, Namespace } from 'socket.io';
import { v4 as uuidv4 } from 'uuid';
import { attachSessionAuth, requireSession } from '@/lib/socket/session-auth';
import { gameStateManager, registerDisconnectForfeitHook } from '@/lib/game-engine-multi/GameStateManager';
import { GroupMatchmaker } from '@/lib/game-engine-multi/GroupMatchmakerV2';
import { markSessionEnded } from './session';
import { clearMoveTimer, setAutoMoveHandler } from './timers';
import { registerAbortHook } from '../shared/abort';
import { playMove } from './play';
import { autoMove } from '@beta-gamer/chess';
import { buildMatchPayload, groupsFromPlayers } from '../shared/multi/group-utils';
import { registerMatchmakingHandlers, startPvPGame, CHESS_MATCH_CONFIG } from './handlers/matchmaking';
import { registerGameMoveHandler } from './handlers/game-move';
import { registerGameControlHandlers } from './handlers/game-control';
import type { ChessGameData } from './types';
import type { Player } from '@/lib/game-engine-multi/GameStateManager';
import type { MatchGroup, MatchStartInfo } from '@/lib/gaas/types';
import socketEventbus from '@/lib/socket/eventbus';
import type { HostedRebalancePayload, HostedSubmitGroupPayload, HostedStartMatchPayload, HostedGetPoolPayload, HostedCreateTicketPayload, HostedAddPlayerPayload, HostedPromoteTicketPayload } from '@/lib/socket/eventbus';

const GAME = 'chess' as const;

const DEFAULT_ELO = 1200;

export const initializeChessGameHandlers = (io: SocketIOServer) => {
  const namespace = io.of('/chess');
  attachSessionAuth(namespace); // reject the handshake before any game:* event can fire

  const emitGameOver = (roomId: string, payload: { winner?: string; reason: string; pgn?: string }) => {
    console.log(`[chess] game:over  roomId=${roomId} winner=${payload.winner ?? 'draw'} reason=${payload.reason}`);
    const room = gameStateManager.getRoom(roomId);
    const fen = (room?.gameData as ChessGameData | undefined)?.fen;
    clearMoveTimer(roomId);
    namespace.to(roomId).emit('game:over', { ...payload, fen });
    markSessionEnded(roomId, payload.winner, payload.reason, payload.pgn);
  };

  // A player who disconnects gets 60s to come back (the room is paused meanwhile). If they don't, GameStateManager ends
  // the game and reports it to the tenant itself (via markSessionEnded, called from GameStateManager for chess specifically
  // — see its own onReconnectWindowExpired) — but it has no way to reach a live socket. This is the piece that was missing
  // everywhere except pool: telling the surviving player their opponent is gone, so they (or a bot in their seat) aren't left
  // sitting on a room GameStateManager deletes five seconds later. Deliberately NOT calling emitGameOver/markSessionEnded
  // here — GameStateManager already did both before this fires; this only clears the clock and broadcasts.
  registerDisconnectForfeitHook(GAME, (roomId, winner) => {
    const room = gameStateManager.getRoom(roomId);
    const fen = (room?.gameData as ChessGameData | undefined)?.fen;
    clearMoveTimer(roomId);
    namespace.to(roomId).emit('game:over', { winner, reason: 'disconnect', fen });
  });

  // The tenant stopped this match (POST /v1/rooms/:roomId/abort). No winner. The clock and AFK timers are cleared first, so nothing fires
  // after the stop; the players are told with `game:over` (`reason: 'cancelled'`, the tenant's text as `abortReason`); the tenant's
  // `game.ended` webhook carries the same text in result.finalState.
  registerAbortHook(GAME, (roomId, { reason }) => {
    const room = gameStateManager.getRoom(roomId);
    const gd = room?.gameData as ChessGameData | undefined;
    clearMoveTimer(roomId);
    gameStateManager.endGame(roomId, undefined);
    namespace.to(roomId).emit('game:over', { winner: undefined, reason: 'cancelled', abortReason: reason, fen: gd?.fen });
    markSessionEnded(roomId, undefined, 'cancelled', gd?.pgn, gd?.fen, { abortReason: reason, abortedBy: 'tenant' });
  });

  // The AFK timeout of a match that allows automatic moves plays one for the player whose turn it is (see config.maxAutoMoves).
  setAutoMoveHandler((roomId, playerId) => {
    const room = gameStateManager.getRoom(roomId);
    const gd = room?.gameData as ChessGameData | undefined;
    if (!room || !gd) return false;
    const san = autoMove(gd.fen, room.moveHistory.length);
    if (!san) return false;
    return playMove(namespace, emitGameOver, roomId, playerId, san, { auto: true }).ok;
  });

  const matchmaker = new GroupMatchmaker(
    (_game: string, matchGroups: MatchGroup[], _config: any, info?: MatchStartInfo) => {
      // Chess is always 1v1 — two groups of one player each
      // groups will be [['p1_id'], ['p2_id']]
      const { players, sockets, groups } = buildMatchPayload(matchGroups, namespace);
      const [player1, player2] = players;
      const [p1Socket, p2Socket] = sockets;

      if (!player1 || !player2 || !p1Socket || !p2Socket) {
        // One side's socket couldn't be resolved (e.g. it dropped/reconnected
        // between queueing and match-forming, leaving a stale socketId in the
        // matched group). Silently proceeding here — as the old check with
        // only `!p1Socket` did — starts the match for whichever player DOES
        // have a live socket and leaves the other stuck on "waiting" forever,
        // since startPvPGame's `opponentSocket?.` calls no-op on null.
        console.warn(
          `[chess] match aborted — socket not resolved (p1=${!!p1Socket} p2=${!!p2Socket}); ` +
          `re-queuing whichever player still has a live socket`
        );
        // Give the still-connected player(s) another shot instead of
        // stranding them with no path forward. Wrapped in an async IIFE
        // just for the tenant lookup below — onMatchFound's own callback
        // type stays synchronous, not changed for this rare re-queue path.
        players.forEach((p, i) => {
          const sock = sockets[i];
          if (!sock) return;
          const sessionId = matchGroups[i]?.players[0]?.sessionId;
          (async () => {
            // Same tenant-isolation reasoning as everywhere else — this
            // player was already correctly tenant-scoped when they first
            // queued; re-queuing them has to preserve that, not silently
            // drop them into the shared no-session bucket.
            let tenantId = '__no_session__';
            if (sessionId) {
              try {
                const { getSessionById } = await import('../../gaas/service');
                const session = await getSessionById(sessionId, 'chess');
                if (session?.tenantId) tenantId = session.tenantId;
              } catch { }
            }
            matchmaker.joinQueue('chess', tenantId, {
              playerId: p.id,
              socketId: sock.id,
              username: p.username,
              rating: 1,
              sessionId,
            }, CHESS_MATCH_CONFIG);
          })();
        });
        return;
      }

      const sessionId = matchGroups[0]?.players[0]?.sessionId ?? matchGroups[1]?.players[0]?.sessionId;
      startPvPGame(p1Socket, player1, player2, p2Socket, sessionId, true, namespace, groups, matchGroups, info);
    },
    namespace,
  );

  // REST → live-process bridge for hosted matchmaking (tenant server has
  // no socket of its own — see checkers/fight-arena's own copies of this
  // block, mirrored here). Subscribed once at module-load time, not
  // per-connection. This is what was missing for chess: katika-server's
  // POST /v1/matchmaking/hosted/ticket dispatches 'hosted:create_ticket_request'
  // and waits up to 3s for a subscriber to call back — chess never had one,
  // so every hosted ticket request timed out with the 503 seen in the logs.
  socketEventbus.subscribe('hosted:rebalance_pool_request', ({ game, tenantId, config, callback }: HostedRebalancePayload) => {
    if (game !== GAME) return;
    callback(matchmaker.rebalanceHostedPool(GAME, tenantId, config));
  });

  socketEventbus.subscribe('hosted:submit_group_request', ({ game, tenantId, config, playerIds, callback }: HostedSubmitGroupPayload) => {
    if (game !== GAME) return;
    const players = playerIds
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

  namespace.on('connection', (socket: Socket) => {
    console.log(`[chess] connect   ${socket.id}`);
    socket.onAny((event, ...args) => {
      console.log(`[chess] ${socket.id} >> ${event}`, args.length ? args : '');
    });

    // Registers this connection the instant it authenticates — populates
    // matchmaker.getConnectedPlayer(), which the hosted:submit_group /
    // hosted:add_player bridges above need to resolve a tenant-supplied
    // playerId into a live socketId (same pattern as checkers/fight-arena).
    const connSession = requireSession(socket);
    if (connSession?.playerId) {
      matchmaker.registerConnection(connSession.playerId, socket.id, connSession.displayName ?? connSession.playerId, connSession.sessionId);
      socket.on('disconnect', () => {
        matchmaker.unregisterConnection(connSession.playerId);
      });
    }

    registerMatchmakingHandlers(socket, namespace, matchmaker);
    registerGameMoveHandler(socket, namespace, emitGameOver);
    registerGameControlHandlers(socket, namespace, emitGameOver, matchmaker);
  });
};