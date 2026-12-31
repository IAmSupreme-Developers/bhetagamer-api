/**
 * fight-arena's real entry point — rewritten from the earlier simple
 * "one waiting room at a time" join to actual GroupMatchmaker, same
 * pattern connect4/socket-handlers.ts uses (checked that file directly
 * before writing this, not improvised). This is what makes team min/max
 * size and min/max groups (game-configs.ts's GAME_MATCH_CONFIGS entry)
 * real, configurable properties instead of the previous hardcoded 1v1
 * hack.
 *
 * `as const` on GAME (matching connect4's convention) means no cast is
 * needed anywhere `GAME` is passed where GameType is expected — the
 * earlier version had an unnecessary `as GameType` cast at the
 * createGameRoom call site, copied from the pilot's pattern without
 * checking whether it was still needed once 'fight-arena' became a real
 * GameType member. It wasn't; removed here.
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
import { FightArenaEngine, type FightArenaState, type FightArenaInput, type FightArenaConfig } from './FightArenaEngine';

const GAME = 'fight-arena' as const;

// Per-match friendly-fire setting — FightArenaConfig carries this per
// GameRoomRuntime.start() call, not hardcoded inside the engine, so a
// future variant (a "friendly fire on" mode, a different room type)
// could pass a different value here without touching FightArenaEngine.ts.
const FRIENDLY_FIRE = false;

const runtimes = new Map<string, GameRoomRuntime<FightArenaState, FightArenaInput, FightArenaConfig>>();

registerRealtimeGameType(GAME, {
  // Closes the exact gap discovered live on the VPS (repeated
  // "[tick-loop] dropped ~5 tick(s) — server overloaded" warnings,
  // traced back to orphaned runtimes with no players left, still
  // ticking forever): when GameStateManager finally deletes a room
  // whose players all disconnected and never returned, this tells
  // fight-arena's OWN runtime registry to actually stop that room's
  // tick loop and drop the reference, instead of leaving it running
  // with nothing left to simulate.
  onRoomRemoved: (roomId) => {
    const runtime = runtimes.get(roomId);
    if (runtime) {
      runtime.abandon();
      runtimes.delete(roomId);
    }
  },
});

export function initializeFightArenaHandlers(io: SocketIOServer): void {
  const ns = io.of(`/${GAME}`);
  attachSessionAuth(ns);

  const matchmaker = new GroupMatchmaker(
    (_game: string, matchGroups: MatchGroup[]) => {
      const { players, sockets, groups } = buildMatchPayload(matchGroups, ns);
      const sessionId = matchGroups
        .flatMap(g => g.players)
        .find(p => p.sessionId)?.sessionId;

      const { room } = createGameRoom({
        game: GAME,
        players,
        sockets,
        groups,
        namespace: ns,
        sessionId,
        initialGameData: {},
        // no afk — real-time room, see docs/5/01
        matchGroups,
      });

      const engine = new FightArenaEngine();
      const runtime = new GameRoomRuntime<FightArenaState, FightArenaInput, FightArenaConfig>(room.id, engine, gameStateManager);
      runtimes.set(room.id, runtime);
      wireRuntimeBroadcasts(ns, room.id, runtime);
      runtime.start(groups, { bounds: { width: 800, height: 450 }, friendlyFire: FRIENDLY_FIRE });

      for (const s of sockets) {
        s?.emit('fight:started', { roomId: room.id, waiting: false });
      }
    },
    ns,
  );

  // REST → live-process bridge for on-demand hosted-pool rebalancing —
  // fight-arena doesn't use the shared registerMatchmakingHandlers()
  // (it has its own queue/room setup above), so it needs this
  // subscription directly, same as every other hosted:*_request
  // subscription elsewhere (checked connect4/socket-handlers.ts's
  // pattern before writing this). Subscribed once here, not
  // per-connection — matches those too.
  socketEventbus.subscribe('hosted:rebalance_pool_request', ({ game, tenantId, config, callback }: HostedRebalancePayload) => {
    if (game !== GAME) return;
    callback(matchmaker.rebalanceHostedPool(GAME, tenantId, config));
  });

  /**
   * 🏢 REST → live-process bridge for hosted:submit_group — lets a real,
   * REST-only tenant server (confirmed via a real integration example:
   * zero sockets, every call a plain fetch) submit a group without ever
   * opening a socket connection itself. playerIds resolve the same way
   * the socket-event version does — via matchmaker.getConnectedPlayer(),
   * the registry populated the instant each PLAYER's own client
   * connects (not the tenant server — individual end users, via the SDK).
   */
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

  /** 🏢 Same REST bridge shape, for hosted:start_match. */
  socketEventbus.subscribe('hosted:start_match_request', ({ game, tenantId, config, groupIds, callback }: HostedStartMatchPayload) => {
    if (game !== GAME) return;
    const pool = matchmaker.getPool(GAME, tenantId, config);
    const groups = pool.filter((g) => groupIds.includes(g.id));
    if (groups.length < config.minGroups) { callback(null); return; }
    matchmaker.startMatch(GAME, tenantId, groups, config);
    callback({ groupCount: groups.length });
  });

  /**
   * 🏢 The remaining ticket-lifecycle REST bridges — get_pool (read-
   * only poll), create_ticket, add_player, promote_ticket. fight-arena
   * had submit_group/start_match/rebalance from an earlier round, built
   * before this richer lifecycle existed at all; these four close the
   * gap, mirrored directly from checkers'/tictactoe's/connect4's own
   * copies. No direct socket-event versions of these three ticket
   * methods, matching every other migrated game — they're REST-only,
   * meant for a tenant server, not a direct socket client.
   */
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
    console.log(`[fight-arena] connection established, socketId=${socket.id}`);
    registerRealtimeHandlers(socket, ns, (roomId) => runtimes.get(roomId));

    /**
     * 🔌 Registers this connection the instant it authenticates — same
     * registry + reasoning as shared/multi/matchmaking.ts's own copy
     * (checked that file's implementation directly before mirroring
     * it here, not reinvented independently). Needed because fight-
     * arena never calls that shared function at all.
     * Connect/disconnect history write added here too — same pattern
     * as every other migrated game, fire-and-forget dynamic import.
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

    socket.on('fight:start', () => {
      console.log(`[fight-arena] fight:start received, socketId=${socket.id}`);
      const session = requireSession(socket);
      console.log(`[fight-arena] requireSession returned:`, session ? `playerId=${session.playerId}` : 'null');
      if (!session) { socket.emit('error', { message: 'Unauthorized' }); return; }

      const config = session.matchConfig ?? getMatchConfig(GAME);
      console.log(`[fight-arena] calling joinQueue with config=`, config);
      try {
        matchmaker.joinQueue(GAME, session.tenantId, {
          playerId: session.playerId,
          socketId: socket.id,
          username: 'fighter',
          rating: 1,
          sessionId: session.sessionId,
        }, config);
        console.log(`[fight-arena] joinQueue returned normally`);
      } catch (err) {
        console.error(`[fight-arena] joinQueue THREW:`, err);
      }
      // Tenant-overridable as of this update: if the session was created
      // with a custom matchConfig (POST /api/v1/sessions' matchConfig
      // field, already resolved and platform-clamped at mint time — see
      // resolveMatchConfig in shared/game-configs.ts), that's what's
      // used here instead of the hardcoded platform default. Falls back
      // to getMatchConfig(GAME) for the vast majority of sessions
      // (nothing customized) and for the dev-only token route, which
      // never sets matchConfig at all.
      //
      // No direct reply here — GroupMatchmaker itself emits
      // matchmaking:group_wait (with the expiresAt countdown added
      // earlier this session) as soon as this call lands, and
      // matchmaking:grouped once the team is full. fight:started only
      // fires once the whole match is actually assembled, above.
    });

    /**
     * 🏢 hosted:submit_group — fight-arena's own copy of the same event
     * the 8 turn-based games get for free via registerMatchmakingHandlers
     * (shared/multi/matchmaking.ts). fight-arena needs its own copy since
     * it never calls that shared function (it has its own bespoke
     * queue/room setup above, see fight:start).
     *
     * 📥 Takes: `playerIds` — plain player ids. 🐛 SECOND fix on this
     *   handler, mirroring the shared version's own correction exactly:
     *   an earlier version required the CALLER to supply socketId per
     *   player directly — wrong, confirmed against a real tenant
     *   integration (beta-gamer.js) that a tenant's own backend server
     *   never holds a socket connection at all, so it genuinely cannot
     *   supply one. Resolved server-side now via
     *   matchmaker.getConnectedPlayer() — the registry populated the
     *   instant any socket authenticates, above.
     * 📤 Emits: `hosted:group_submitted` on success, or `error` (code
     *   INVALID_GROUP) if fewer than groupMinSize players were actually
     *   resolved as currently connected.
     */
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

    /**
     * 🏢 hosted:start_match — fires a match RIGHT NOW from specific
     * groups already sitting in the hosted pool (populated via
     * hosted:submit_group above). No wait, no starting countdown — the
     * tenant already decided; this just executes it. Same "hosted means
     * full control" principle as everywhere else in this file.
     *
     * 📥 Takes: `groupIds` — which groups from THIS tenant's own hosted
     *   pool (matchmaker.getPool is already tenant-scoped) to match
     *   together.
     * 📤 Emits: `error` (code NOT_ENOUGH_GROUPS) if fewer than minGroups
     *   were found among the given groupIds; otherwise the room gets
     *   created directly via onMatchFound (same path a normal auto-queue
     *   match takes) — the requesting socket learns about it the same
     *   way any matched player does, via fight:started.
     */
    socket.on('hosted:start_match', (data: { groupIds: string[] }) => {
      const session = requireSession(socket);
      const config = session?.matchConfig ?? getMatchConfig(GAME);
      const tenantId = session?.tenantId ?? '__no_session__';

      const pool = matchmaker.getPool(GAME, tenantId, config);
      const groups = pool.filter(g => data.groupIds.includes(g.id));
      if (groups.length < config.minGroups) {
        socket.emit('error', { message: 'Not enough groups to start match', code: 'NOT_ENOUGH_GROUPS' });
        return;
      }
      matchmaker.startMatch(GAME, tenantId, groups, config);
      socket.emit('hosted:match_started', { groupCount: groups.length });
    });

    // Same hosted:rebalance_pool a connected tenant client gets on the
    // 8 games using registerMatchmakingHandlers (shared/multi/
    // matchmaking.ts) — fight-arena needs its own copy since it never
    // calls that shared function. Deliberately identical semantics: no
    // auto-match-start, tenant still calls the room's own equivalent of
    // hosted:start_match explicitly afterward.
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