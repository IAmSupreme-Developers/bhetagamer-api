/**
 * football's entry point — copies fight-arena/socket-handlers.ts's structure (GroupMatchmaker + the full hosted:*_request
 * REST bridge via socketEventbus, which katika-server's tracker needs the same way it needs it for every other game), but
 * simplified to always-1v1: groups are always exactly two single-player sides, no team loop, no friendlyFire concept.
 */

import type { Server as SocketIOServer, Socket } from 'socket.io';
import { v4 as uuidv4 } from 'uuid';
import { attachSessionAuth, requireSession } from '@/lib/socket/session-auth';
import { gameStateManager, registerRealtimeGameType } from '../../game-engine-multi/GameStateManager';
import { GroupMatchmaker } from '../../game-engine-multi/GroupMatchmakerV2';
import { buildMatchPayload } from '../shared/multi/group-utils';
import { createGameRoom } from '../shared/multi/room-factory';
import { getMatchConfig } from '../shared/game-configs';
import type { MatchGroup } from '@/lib/gaas/types';
import socketEventbus from '@/lib/socket/eventbus';
import type { HostedRebalancePayload, HostedSubmitGroupPayload, HostedStartMatchPayload, HostedGetPoolPayload, HostedCreateTicketPayload, HostedAddPlayerPayload, HostedPromoteTicketPayload } from '@/lib/socket/eventbus';
import { GameRoomRuntime } from '../shared/engine/game-room-runtime';
import { registerRealtimeHandlers, wireRuntimeBroadcasts } from '../shared/engine/socket-wiring';
import { FootballEngine, type FootballState, type FootballInput, type FootballConfig } from './FootballEngine';

const GAME = 'football' as const;

const PITCH_BOUNDS = { width: 640, height: 360 }; // landscape — goals on the left/right edges
const MATCH_DURATION_MS = 75_000;

const runtimes = new Map<string, GameRoomRuntime<FootballState, FootballInput, FootballConfig>>();

registerRealtimeGameType(GAME, {
  // Same orphaned-tick-loop cleanup fight-arena registers — without this, a room whose
  // both players disconnect and never return keeps ticking forever after GameStateManager
  // deletes the room record itself.
  onRoomRemoved: (roomId) => {
    const runtime = runtimes.get(roomId);
    if (runtime) {
      runtime.abandon();
      runtimes.delete(roomId);
    }
  },
});

export function initializeFootballHandlers(io: SocketIOServer): void {
  const ns = io.of(`/${GAME}`);
  attachSessionAuth(ns);

  const matchmaker = new GroupMatchmaker(
    (_game: string, matchGroups: MatchGroup[]) => {
      const { players, sockets, groups } = buildMatchPayload(matchGroups, ns);
      const sessionId = matchGroups
        .flatMap((g) => g.players)
        .find((p) => p.sessionId)?.sessionId;

      const { room } = createGameRoom({
        game: GAME,
        players,
        sockets,
        groups,
        namespace: ns,
        sessionId,
        initialGameData: {},
        // no afk — real-time room, see docs/5/01 (same as fight-arena)
        matchGroups,
      });

      const engine = new FootballEngine();
      const runtime = new GameRoomRuntime<FootballState, FootballInput, FootballConfig>(room.id, engine, gameStateManager);
      runtimes.set(room.id, runtime);
      wireRuntimeBroadcasts(ns, room.id, runtime);
      runtime.start(groups, { bounds: PITCH_BOUNDS, matchDurationMs: MATCH_DURATION_MS });

      for (const s of sockets) {
        s?.emit('football:started', { roomId: room.id, waiting: false });
      }
    },
    ns,
  );

  // REST → live-process bridges — identical shape to fight-arena's own copies (checked that
  // file directly before writing these, not reinvented). football never calls the shared
  // registerMatchmakingHandlers() (it has its own GroupMatchmaker wiring above), so it needs
  // its own subscriptions, same reason fight-arena needs its own.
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
    matchmaker.startMatch(GAME, tenantId, groups, config);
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
    registerRealtimeHandlers(socket, ns, (roomId) => runtimes.get(roomId));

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

    // Each client already measures its OWN round-trip to this server every few seconds (the
    // generic net:ping mechanism, session-auth.ts) — this just relays that number to whoever
    // else is in the room, so both players can see both latencies instead of only their own.
    // Display-only: nothing here reads or affects gameplay, so a client lying about its own
    // number can only mislead the OPPONENT's UI about THAT client's ping, never gain an actual
    // advantage — clamped to a sane range anyway rather than trusted blindly.
    socket.on('net:latency', (data: { ms?: number }) => {
      const room = gameStateManager.getRoomBySocketId(socket.id);
      if (!room) return;
      const session = requireSession(socket);
      if (!session) return;
      const ms = Math.max(0, Math.min(5000, Number(data?.ms) || 0));
      ns.to(room.id).emit('opponent:latency', { playerId: session.playerId, ms });
    });

    socket.on('football:start', () => {
      const session = requireSession(socket);
      if (!session) { socket.emit('error', { message: 'Unauthorized' }); return; }

      const config = session.matchConfig ?? getMatchConfig(GAME);
      matchmaker.joinQueue(GAME, session.tenantId, {
        playerId: session.playerId,
        socketId: socket.id,
        username: 'player',
        rating: 1,
        sessionId: session.sessionId,
      }, config);
      // No direct reply here — GroupMatchmaker emits matchmaking:group_wait/matchmaking:grouped
      // as it goes; football:started only fires once the match is actually assembled, above.
    });

    socket.on('hosted:submit_group', (data: { playerIds: string[] }) => {
      const session = requireSession(socket);
      const config = session?.matchConfig ?? getMatchConfig(GAME);
      const tenantId = session?.tenantId ?? '__no_session__';

      const players = data.playerIds
        .map((pid) => {
          const conn = matchmaker.getConnectedPlayer(pid);
          return conn ? { playerId: pid, socketId: conn.socketId, username: conn.username, rating: 1 } : null;
        })
        .filter((p): p is { playerId: string; socketId: string; username: string; rating: number } => p !== null);

      if (players.length < config.groupMinSize) {
        socket.emit('error', { message: 'Not enough valid players for group', code: 'INVALID_GROUP' });
        return;
      }

      const group: MatchGroup = { id: uuidv4(), players, rating: 1, createdAt: Date.now() };
      matchmaker.submitGroup(GAME, tenantId, group, config);
      socket.emit('hosted:group_submitted', { groupId: group.id, playerCount: players.length });
    });

    socket.on('hosted:start_match', (data: { groupIds: string[] }) => {
      const session = requireSession(socket);
      const config = session?.matchConfig ?? getMatchConfig(GAME);
      const tenantId = session?.tenantId ?? '__no_session__';

      const pool = matchmaker.getPool(GAME, tenantId, config);
      const groups = pool.filter((g) => data.groupIds.includes(g.id));
      if (groups.length < config.minGroups) {
        socket.emit('error', { message: 'Not enough groups to start match', code: 'NOT_ENOUGH_GROUPS' });
        return;
      }
      matchmaker.startMatch(GAME, tenantId, groups, config);
      socket.emit('hosted:match_started', { groupCount: groups.length });
    });

    socket.on('hosted:rebalance_pool', () => {
      const session = requireSession(socket);
      const config = session?.matchConfig ?? getMatchConfig(GAME);
      const tenantId = session?.tenantId ?? '__no_session__';
      const result = matchmaker.rebalanceHostedPool(GAME, tenantId, config);
      if (!result) {
        socket.emit('error', { message: 'Not enough staged players to form a valid match', code: 'INSUFFICIENT_PLAYERS' });
        return;
      }
      socket.emit('hosted:pool_rebalanced', { groups: result });
    });
  });
}
