import { Server as SocketIOServer, Socket } from 'socket.io';
import { attachSessionAuth, requireSession, requireOwnPlayerId } from '@/lib/socket/session-auth';
import { v4 as uuidv4 } from 'uuid';
import { gameStateManager, registerDisconnectForfeitHook, Player, BaseGameData, registerGameDataRevive } from '@/lib/game-engine-multi/GameStateManager';
import { GroupMatchmaker } from '@/lib/game-engine-multi/GroupMatchmakerV2';
import { registerBaseHandlers, ownsSeat } from '../shared/multi/socket-base';
import { publicPlayers } from '../shared/multi/seat-guards';
import { buildMatchPayload, groupsFromPlayers } from '../shared/multi/group-utils';
import { createGameRoom } from '../shared/multi/room-factory';
import { randomBytes } from 'node:crypto';
import { safeMarkSessionEnded } from '../shared/lifecycle';
import { registerWebhookRecord } from '../shared/session';
import { registerAbortHook } from '../shared/abort';
import { getMatchConfig } from '../shared/game-configs';
import type { GameType, MatchGroup, MatchPlayer, MatchStartInfo } from '../../gaas/types';
import type { ArcheryAction, ArcheryState } from '@beta-gamer/archery';
import {
  startArchery, viewOf, revive, readyAction, shootAction, timeoutAction, nextTimer, gameOverInfo, scoresOf, REJECT_TEXT,
  parseShot, logAction, leaveAction, matchRecordOf, setupOf,
} from './actions';
import type { ActionOutcome, MatchLog } from './actions';
import socketEventbus from '@/lib/socket/eventbus';
import type { HostedSubmitGroupPayload, HostedStartMatchPayload, HostedGetPoolPayload, HostedCreateTicketPayload, HostedAddPlayerPayload, HostedPromoteTicketPayload } from '@/lib/socket/eventbus';

const GAME: GameType = 'archery';

function generateRoomCode(): string {
  return Math.random().toString(36).substring(2, 8).toUpperCase();
}

const secretSeed = (): number => randomBytes(4).readUInt32BE(0);

/** The tenant's gameRules override, first connected player's session that carries one (same rule as before).
 *  Returned raw: @beta-gamer/archery clamps and ignores anything bad. */
function resolveRoomArcheryOverrides(sockets: (Socket | null | undefined)[]): unknown {
  for (const s of sockets) {
    if (!s) continue;
    const session = requireSession(s);
    if (session?.gameRules) return session.gameRules;
  }
  return undefined;
}

interface ArcheryGameData extends BaseGameData, MatchLog {
  /** THE game state: the @beta-gamer/archery state, plain JSON. There is no engine object. */
  match: ArcheryState;
  sessionId?: string;
  /** false turns the server timers off (ready timeout, shot clock, auto-shots). */
  afkTimeoutEnabled: boolean;
}

// The server owns the timers; the package only says when each is due (status()). Kept outside gameData: timers are not JSON.
const roomTimers = new Map<string, ReturnType<typeof setTimeout>>();
const clearRoomTimer = (roomId: string) => {
  const t = roomTimers.get(roomId);
  if (t) { clearTimeout(t); roomTimers.delete(roomId); }
};
let rearm: ((roomId: string) => void) | null = null;

// Redis rehydrate: gameData.match is plain JSON, so only validate it and re-arm its timer. A room persisted by the
// previous version (an `engine` object, no `match`) cannot be converted and is left alone.
registerGameDataRevive(GAME, (gameData, room) => {
  const gd = gameData as ArcheryGameData;
  if (!gd || !gd.match) return;
  const m = revive(gd.match);
  if (!m) return;
  gd.match = m;
  setTimeout(() => rearm?.(room.id), 0);
});

export const initializeArcheryHandlers = (io: SocketIOServer) => {
  const ns = io.of(`/${GAME}`);
  attachSessionAuth(ns); // reject handshake before any game:* event can fire

  // What the tenant is sent when a match ends: every action in order, the setup, the final state (no flight paths) and the rules
  // version. Built by the package from the action log, so it always replays to the result.
  registerWebhookRecord(GAME, (room) => matchRecordOf(room.gameData as unknown as ArcheryGameData));

  const emitGameOver = (roomId: string, winner: string | undefined, reason: string) => {
    clearRoomTimer(roomId);
    // A player resigned or was removed (AFK) before the match finished: the package ends the match for them, so the log, the totals
    // and the record agree with the result the tenant is told.
    const live = gameStateManager.getRoom(roomId)?.gameData as ArcheryGameData | undefined;
    if (live?.match && live.match.phase !== 'resolved' && winner && reason !== 'cancelled') {
      const loser = live.match.players.find((p) => p !== winner);
      const left = loser ? leaveAction(live, loser) : null;
      if (left) live.match = left;
    }
    gameStateManager.endGame(roomId, winner);
    const room = gameStateManager.getRoom(roomId);
    const gd = room?.gameData as ArcheryGameData | undefined;
    ns.to(roomId).emit('game:over', {
      winner,
      winners: winner ? [winner] : [],
      totals: gd?.match ? scoresOf(gd.match) : {},
      reason,
    });
    safeMarkSessionEnded(roomId, GAME, winner, reason);
  };

  // The tenant stopped this match (POST /v1/rooms/:roomId/abort). No winner. The room timer is cleared first, so nothing fires after
  // the stop; the players are told with `game:over` (`reason: 'cancelled'`, the tenant's text as `abortReason`).
  registerAbortHook(GAME, (roomId, { reason }) => {
    clearRoomTimer(roomId);
    gameStateManager.endGame(roomId, undefined);
    ns.to(roomId).emit('game:over', { winner: undefined, winners: [], totals: {}, reason: 'cancelled', abortReason: reason });
    safeMarkSessionEnded(roomId, GAME, undefined, 'cancelled', { abortReason: reason, abortedBy: 'tenant' });
  });

  /** (Re)arm the one timer the match needs next: the ready timeout while waiting for `ready`, the shot clock while aiming. */
  const armTimer = (roomId: string) => {
    clearRoomTimer(roomId);
    const room = gameStateManager.getRoom(roomId);
    const gd = room?.gameData as ArcheryGameData | undefined;
    if (!room || !gd?.match || !gd.afkTimeoutEnabled || room.state === 'finished') return;
    const next = nextTimer(gd.match);
    if (!next) return;
    roomTimers.set(roomId, setTimeout(() => onTimer(roomId, next.kind), Math.max(0, next.atMs - Date.now())));
  };
  rearm = armTimer;

  /** Apply a result: store the new state, tell everyone in ONE update (events + state), then end the game or re-arm. */
  const commit = (roomId: string, result: ActionOutcome, socket: Socket | null, moveType: string, playerId?: string, action?: ArcheryAction): boolean => {
    if (!result.ok) {
      socket?.emit('error', { message: REJECT_TEXT[result.reason] ?? result.reason, code: result.reason });
      return false;
    }
    const room = gameStateManager.getRoom(roomId);
    const gd = room?.gameData as ArcheryGameData | undefined;
    if (!room || !gd) return false;
    gd.match = result.state;
    if (action) logAction(gd, action); // set everything on gd BEFORE the save: updateGameState copies it
    gameStateManager.updateGameState(roomId, gd, { type: moveType, playerId });
    ns.to(roomId).emit('archery:update', { events: result.events, ...viewOf(result.state) });
    if (result.state.phase === 'resolved') {
      const { winner, reason } = gameOverInfo(result.state);
      emitGameOver(roomId, winner, reason);
    } else {
      armTimer(roomId);
    }
    return true;
  };

  function onTimer(roomId: string, kind: 'ready' | 'shot') {
    roomTimers.delete(roomId);
    const room = gameStateManager.getRoom(roomId);
    const gd = room?.gameData as ArcheryGameData | undefined;
    if (!room || !gd?.match || room.state === 'finished') return;
    // A paused room (a player dropped and has time to reconnect) must not lose arrows meanwhile: look again shortly.
    if (room.state !== 'playing') { roomTimers.set(roomId, setTimeout(() => onTimer(roomId, kind), 2000)); return; }
    const nowMs = Date.now();
    commit(roomId, timeoutAction(gd.match, kind, nowMs), null, kind === 'ready' ? 'ready_timeout' : 'shot_timeout', undefined, { type: 'timeout', kind, nowMs });
  }

  // A player who disconnects gets 60s to come back (the room is paused meanwhile). If they don't, GameStateManager ends
  // the game and reports the result to the tenant itself (settling any stake) — but it has no way to reach a live socket.
  // This is the piece that was missing everywhere except pool: telling the surviving player(s) their opponent is gone, so
  // they (or a bot in their seat) aren't left sitting on a room that GameStateManager deletes five seconds later. Deliberately
  // NOT calling emitGameOver/endGame/safeMarkSessionEnded here — GameStateManager already did all three before this fires;
  // this only clears the timer and broadcasts.
  registerDisconnectForfeitHook(GAME, (roomId, winner) => {
    clearRoomTimer(roomId);
    ns.to(roomId).emit('game:over', { winner, winners: winner ? [winner] : [], reason: 'disconnect' });
  });

  const startGame = ({ players, sockets, sessionId, afkTimeoutEnabled, groups: incomingGroups, matchGroups, matchInfo }: {
    players: Player[]; sockets: (Socket | null)[]; sessionId?: string;
    afkTimeoutEnabled: boolean; groups?: string[][]; matchGroups?: MatchGroup[]; matchInfo?: MatchStartInfo;
  }) => {
    const groups = incomingGroups ?? groupsFromPlayers(players);
    const match = startArchery(players.map(p => p.id), resolveRoomArcheryOverrides(sockets), Date.now(), secretSeed());
    if (!match) { console.error(`[${GAME}] cannot start: archery is 1v1 (got ${players.length} players)`); return; }

    const { room } = createGameRoom({
      game: GAME,
      players,
      sockets,
      groups,
      namespace: ns,
      sessionId,
      initialGameData: { match, sessionId, afkTimeoutEnabled, setup: setupOf(match), actions: [] },
      matchGroups,
      matchInfo,
    });

    ns.to(room.id).emit('game:started', {
      roomId: room.id,
      players: publicPlayers(room.players),
      ...viewOf(match),
      events: [{ type: 'end_started', end: 0, first: match.players[match.turn], scene: match.scene }],
    });
    armTimer(room.id);
  };

  // ── Matchmaker ───────────────────────────────────────────────────────────
  const matchmaker = new GroupMatchmaker(
    (_game: string, matchGroups: MatchGroup[], _config: any, info?: MatchStartInfo) => {
      const { players, sockets, groups } = buildMatchPayload(matchGroups, ns);
      // 🐛 sessionId was never extracted here before (N-groups-safe form,
      // since archery supports 2-4 solo groups per match, unlike the
      // 2-group `g1 ?? g2` shorthand other 1v1 games use) — without it,
      // archery matches formed via the matchmaker never resolved a GaaS
      // session, so game.ended (and now match.started) could never fire.
      const sessionId = matchGroups.flatMap(g => g.players).find(p => p.sessionId)?.sessionId;
      startGame({ players, sockets, groups, sessionId, afkTimeoutEnabled: true, matchGroups, matchInfo: info });
    },
    ns,
  );

  /**
   * 🌐 REST → live-process bridge for the full hosted lifecycle —
   * mirrors ludo's own copy exactly. Archery previously reached this
   * via shared/multi/matchmaking.ts's registerMatchmakingHandlers —
   * given its own inline copy here now (option (b): archery gets its
   * own copy, matching every other migrated game, rather than
   * swapping the shared file itself and affecting chess/chkobe before
   * they're actually migrated).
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

    /**
     * 🔌 Registers this connection the instant it authenticates, and
     * writes connect/disconnect history onto the session record — same
     * registry, same fire-and-forget dynamic-import pattern as every
     * other migrated game. Archery had NONE of this before this
     * migration — connectedPlayers was never populated at all, meaning
     * hosted:submit_group/add_player would have failed identically to
     * checkers' own original gap (players never resolvable via
     * getConnectedPlayer, since nothing ever registered them).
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
        const sockets = room.players.map(p => p.socketId === socket.id ? socket : ns.sockets.get(p.socketId));
        startGame({ players: room.players, sockets: sockets.map(s => s ?? null), sessionId: data.sessionId, afkTimeoutEnabled: data.afkTimeoutEnabled !== false });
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
      const tenantId = requireSession(socket)?.tenantId ?? '__no_session__';
      const pool = matchmaker.getPool(GAME, tenantId, config);
      const groups = pool.filter(g => data.groupIds.includes(g.id));
      if (groups.length < config.minGroups) {
        socket.emit('error', { message: 'Not enough groups to start match', code: 'NOT_ENOUGH_GROUPS' });
        return;
      }
      const session = requireSession(socket);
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

    // ── Ready: the next shooter confirms (not before the minimum pause, not after the ready timeout) ──
    socket.on('archery:ready', (data: { roomId: string; playerId: string }) => {
      const room = gameStateManager.getRoom(data?.roomId);
      if (!room || room.state !== 'playing') { socket.emit('error', { message: 'Game not in progress' }); return; }
      if (!ownsSeat(socket, room, data.playerId)) { socket.emit('error', { message: 'Not your seat' }); return; }
      const gd = room.gameData as ArcheryGameData;
      const nowMs = Date.now();
      commit(data.roomId, readyAction(gd.match, data.playerId, nowMs), socket, 'ready', data.playerId, { type: 'ready', playerId: data.playerId, nowMs });
    });

    // ── Shoot: the client sends INPUTS only (bowId, arrowId, yawDeg, pitchDeg, draw, holdMs). The package works out where the
    //    arrow lands; a client can no longer say where it hit. The secret seed is picked here, per shot, and revealed in the result. ──
    socket.on('archery:shoot', (data: { roomId: string; playerId: string; bowId: string; arrowId: string; yawDeg: number; pitchDeg: number; draw: number; holdMs: number }) => {
      const room = gameStateManager.getRoom(data?.roomId);
      if (!room || room.state !== 'playing') { socket.emit('error', { message: 'Game not in progress' }); return; }
      if (!ownsSeat(socket, room, data.playerId)) { socket.emit('error', { message: 'Not your seat' }); return; }
      const gd = room.gameData as ArcheryGameData;
      const nowMs = Date.now(), seed = secretSeed(), input = parseShot(data);
      commit(data.roomId, shootAction(gd.match, data.playerId, data, nowMs, seed), socket, 'shoot', data.playerId,
        input ? { type: 'shot', playerId: data.playerId, nowMs, secretSeed: seed, input } : undefined);
    });

    registerBaseHandlers(socket, ns, GAME, emitGameOver, (_s, room) => {
      // the same view as game:started and archery:update (state, rules, totals, status), so a client that
      // dropped and came back can rebuild the whole range from this alone.
      const gd = room.gameData as ArcheryGameData;
      return viewOf(gd.match);
    }, (socketId) => matchmaker.leaveQueueBySocketId(GAME, socketId), (room) => {
      // What a viewer needs to draw the range: the same state, rules and running totals a player gets on reconnect.
      const gd = room.gameData as ArcheryGameData;
      return viewOf(gd.match);
    });
  });
};