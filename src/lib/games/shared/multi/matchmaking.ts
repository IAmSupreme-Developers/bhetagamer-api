import { Socket, Namespace } from 'socket.io';
import { v4 as uuidv4 } from 'uuid';
import { GroupMatchmaker } from '../../../game-engine-multi/GroupMatchmaker';
import { gameStateManager, Player } from '../../../game-engine-multi/GameStateManager';
import { requireSession, requireOwnPlayerId } from '../../../socket/session-auth';
import { MatchPlayer, MatchGroup, MatchConfig } from '../../../gaas/types';
import type { GameType } from '../../../gaas/types';
import socketEventbus from '../../../socket/eventbus';
import type { HostedSubmitGroupPayload, HostedStartMatchPayload } from '../../../socket/eventbus';

/**
 * 🌐 REST → live-process bridge for hosted:submit_group/start_match —
 * lets the 8 turn-based games sharing registerMatchmakingHandlers (this
 * file) respond to POST /api/v1/matchmaking/hosted/submit-group and
 * .../start-match, the same way fight-arena already does with its own
 * copy of this subscription. Real, confirmed gap this closes: those
 * REST routes always dispatch via socketEventbus regardless of which
 * game they're for, but until now NOTHING subscribed on this file's
 * side — every hosted REST call for checkers, chess, connect4, or any
 * other shared-pattern game silently timed out after 3s and returned
 * 503, no matter how correctly connected the players were. Confirmed
 * live: checkers, both players ACCEPTed and connected correctly,
 * hosted:submit_group_request dispatched correctly, and the REST route
 * still 503'd — because nothing was listening at all.
 *
 * registerMatchmakingHandlers runs once PER CONNECTION (called from
 * inside each game's own `ns.on('connection', ...)`), so subscribing
 * directly inside it would create a new duplicate eventbus listener on
 * every single connection. This Set guards it to exactly ONE real
 * subscription per game name, no matter how many times the function
 * that calls it runs.
 */
const hostedBridgeRegisteredGames = new Set<string>();

function ensureHostedBridge(game: string, matchmaker: GroupMatchmaker): void {
  if (hostedBridgeRegisteredGames.has(game)) return;
  hostedBridgeRegisteredGames.add(game);

  socketEventbus.subscribe('hosted:submit_group_request', ({ game: reqGame, tenantId, config, playerIds, callback }: HostedSubmitGroupPayload) => {
    if (reqGame !== game) return;
    const players: MatchPlayer[] = playerIds
      .map((pid) => {
        const conn = matchmaker.getConnectedPlayer(pid);
        return conn ? { playerId: pid, socketId: conn.socketId, username: conn.username, rating: 1 } : null;
      })
      .filter((p): p is MatchPlayer => p !== null);

    if (players.length < config.groupMinSize) { callback(null); return; }

    const group: MatchGroup = { id: uuidv4(), players, rating: 1, createdAt: Date.now() };
    matchmaker.submitGroup(game, tenantId, group, config);
    callback({ groupId: group.id, playerCount: players.length });
  });

  socketEventbus.subscribe('hosted:start_match_request', ({ game: reqGame, tenantId, config, groupIds, callback }: HostedStartMatchPayload) => {
    if (reqGame !== game) return;
    const pool = matchmaker.getPool(game, tenantId);
    const groups = pool.filter((g) => groupIds.includes(g.id));
    if (groups.length < config.minGroups) { callback(null); return; }
    matchmaker.startMatch(game, tenantId, groups, config);
    callback({ groupCount: groups.length });
  });
}

export interface StartGameOptions {
  players: Player[];
  sockets: any[];
  sessionId?: string;
  afkTimeoutEnabled: boolean;
  /**
   * Nested group structure: Array<Array<playerId>>
   * Outer = teams/sides. Inner = teammates on the same side.
   * e.g. 1v1: [['p1'], ['p2']]
   *      2v2: [['p1','p2'], ['p3','p4']]
   *      4p Ludo: [['p1'], ['p2'], ['p3'], ['p4']]
   * When provided, startGame passes this to gameStateManager.setGroups(roomId, groups)
   * so game engines can use teams.ts helpers for win condition resolution.
   */
  groups?: string[][];
}

function generateRoomCode(): string {
  return Math.random().toString(36).substring(2, 8).toUpperCase();
}

/**
 * Registers matchmaking:join, matchmaking:leave, private:create, private:join,
 * host:create, hosted:submit_group, hosted:start_match.
 * Uses GroupMatchmaker for all queue/group/pool logic.
 */
export function registerMatchmakingHandlers(
  socket: Socket,
  namespace: Namespace,
  game: string,
  matchmaker: GroupMatchmaker,
  config: MatchConfig,
  startGame: (opts: StartGameOptions) => void,
): void {
  /**
   * 🔌 Registers this connection the instant it authenticates — before
   * the player has joined any queue, room, or hosted group. This is
   * what makes hosted:submit_group (and its REST equivalent) able to
   * resolve a tenant-supplied playerId into a live socketId at all: a
   * real tenant's own backend server never holds a socket connection
   * itself (confirmed against a real integration — every call is a
   * plain REST fetch, zero sockets), so nothing outside this process
   * could ever supply that mapping directly.
   * 📥 Takes: nothing extra — reads playerId straight off the same
   *   verified session attachSessionAuth already attached to this
   *   socket before this handler ever runs.
   */
  const session = requireSession(socket);
  if (session?.playerId) {
    matchmaker.registerConnection(session.playerId, socket.id, session.displayName ?? session.playerId);
    socket.on('disconnect', () => matchmaker.unregisterConnection(session.playerId));
  }

  ensureHostedBridge(game, matchmaker);

  // ── Private room: host creates ─────────────────────────────────────────
  socket.on('private:create', async (data: {
    username: string; playerId?: string; elo?: number;
    afkTimeoutEnabled?: boolean; sessionId?: string;
  }) => {
    let tenantId: string | undefined;
    let mode: 'live' | 'test' | 'training' | undefined;
    if (data.sessionId) {
      try {
        const { getSessionById } = await import('../../../gaas/service');
        const session = await getSessionById(data.sessionId, game as GameType);
        if (session) { tenantId = session.tenantId; mode = session.mode; }
      } catch {}
    }
    if (data.playerId && !requireOwnPlayerId(socket, data.playerId)) return;
    const playerId = data.playerId || uuidv4();
    const player: Player = { id: playerId, socketId: socket.id, username: data.username, elo: data.elo ?? 1200 };
    const roomCode = generateRoomCode();
    const room = gameStateManager.createPrivateRoom(game, config.maxGroups, player, roomCode, tenantId, mode);
    socket.join(room.id);
    socket.emit('private:created', { roomId: room.id, roomCode, playerId });
  });

  // ── Hosted room: host creates ────────────────────────────────────────
  socket.on('hosted:create', async (data: {
    username: string; playerId?: string; elo?: number;
    afkTimeoutEnabled?: boolean; sessionId?: string;
  }) => {
    let tenantId: string | undefined;
    let mode: 'live' | 'test' | 'training' | undefined;
    let roomCode = generateRoomCode();
    if (data.sessionId) {
      try {
        const { getSessionById } = await import('../../../gaas/service');
        const session = await getSessionById(data.sessionId, game as GameType);
        if (session) { tenantId = session.tenantId; mode = session.mode; }
        if (session?.roomCode) roomCode = session.roomCode;
      } catch {}
    }
    if (data.playerId && !requireOwnPlayerId(socket, data.playerId)) return;
    const playerId = data.playerId || uuidv4();
    const player: Player = { id: playerId, socketId: socket.id, username: data.username, elo: data.elo ?? 1200 };
    const totalPlayers = config.groupMaxSize * config.maxGroups;
    const room = gameStateManager.createPrivateRoom(game, totalPlayers, player, roomCode, tenantId, mode, 'hosted');
    socket.join(room.id);
    socket.emit('private:created', { roomId: room.id, roomCode, playerId });

    // Register sessionId → roomId for later lookups.
    if (data.sessionId) {
      gameStateManager.updateGameState(room.id, { sessionId: data.sessionId });
    }
  });

  // ── Private room: guest joins by code ──────────────────────────────────
  socket.on('private:join', async (data: {
    username: string; playerId?: string; elo?: number;
    roomCode: string; afkTimeoutEnabled?: boolean; sessionId?: string;
  }) => {
    let joinerTenantId: string | undefined;
    let joinerMode: 'live' | 'test' | 'training' | undefined;
    if (data.sessionId) {
      try {
        const { getSessionById } = await import('../../../gaas/service');
        const session = await getSessionById(data.sessionId, game as GameType);
        if (session) { joinerTenantId = session.tenantId; joinerMode = session.mode; }
      } catch {}
    }

    const room = gameStateManager.getRoomByCode(data.roomCode, joinerTenantId);
    if (!room) { socket.emit('error', { message: 'Room not found', code: 'ROOM_NOT_FOUND' }); return; }
    if (room.gameType !== game) { socket.emit('error', { message: 'Wrong game', code: 'WRONG_GAME' }); return; }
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

    namespace.to(room.id).emit('private:player_joined', { playerId, username: data.username, playerCount: room.players.length });

    if (room.players.length === config.maxGroups) {
      const sockets = room.players.map(p => p.socketId === socket.id ? socket : namespace.sockets.get(p.socketId));
      startGame({ players: room.players, sockets, sessionId: data.sessionId, afkTimeoutEnabled: data.afkTimeoutEnabled !== false });
    }
  });

  // ── Matchmaking: join queue ──────────────────────────────────────────
  socket.on('matchmaking:join', async (data: {
    username: string; playerId?: string; elo?: number;
    afkTimeoutEnabled?: boolean; sessionId?: string;
  }) => {
    if (data.playerId && !requireOwnPlayerId(socket, data.playerId)) return;
    const playerId = data.playerId || uuidv4();
    matchmaker.registerConnection(playerId, socket.id, data.username); // refresh with the real display name now that we have one

    // Real tenant isolation, not just a game/config partition — without
    // this, two different tenants' players whose sessions happen to
    // resolve to the same MatchConfig could be matched into the same
    // live game (found live, GroupMatchmaker.ts's own class docstring
    // has the full explanation). sessionId is optional on this event —
    // when absent (no session, e.g. some dev/local testing paths),
    // falls back to a shared sentinel bucket rather than leaving
    // tenantId undefined; that's still safe (groups session-less
    // connections together, never mixes a REAL tenant's players with
    // anyone else's), it just isn't isolated from other session-less
    // traffic, which has no tenant boundary to protect in the first
    // place.
    let tenantId = '__no_session__';
    if (data.sessionId) {
      try {
        const { getSessionById } = await import('../../../gaas/service');
        const session = await getSessionById(data.sessionId, game as GameType);
        if (session?.status === 'ended')  { socket.emit('error', { message: 'Session already ended',  code: 'SESSION_ENDED'  }); return; }
        if (session?.status === 'active') { socket.emit('error', { message: 'Session already active', code: 'SESSION_ACTIVE' }); return; }
        if (session?.tenantId) tenantId = session.tenantId;
      } catch {}
    }

    const matchPlayer: MatchPlayer = {
      playerId,
      socketId: socket.id,
      username: data.username,
      rating: 1,
      sessionId: data.sessionId,
    };

    matchmaker.joinQueue(game, tenantId, matchPlayer, config);
  });

  socket.on('matchmaking:leave', (data: { playerId: string }) => {
    if (!requireOwnPlayerId(socket, data.playerId)) return;
    const existingRoom = gameStateManager.getRoomByPlayerId(data.playerId);
    if (existingRoom?.state === 'playing') { socket.emit('matchmaking:already_started', { roomId: existingRoom.id }); return; }
    matchmaker.leaveQueue(game, data.playerId);
  });

  socket.on('matchmaking:join_group', async (data: {
    username: string; playerId: string; sessionId?: string; groupId: string;
    elo?: number;
  }) => {
    if (!requireOwnPlayerId(socket, data.playerId)) return;
    const playerId = data.playerId;

    // Same tenant-isolation reasoning as matchmaking:join above.
    let tenantId = '__no_session__';
    if (data.sessionId) {
      try {
        const { getSessionById } = await import('../../../gaas/service');
        const session = await getSessionById(data.sessionId, game as GameType);
        if (session?.tenantId) tenantId = session.tenantId;
      } catch {}
    }

    const player: MatchPlayer = {
      playerId,
      socketId: socket.id,
      username: data.username,
      rating: 1,
      sessionId: data.sessionId,
    };

    matchmaker.joinQueue(game, tenantId, player, config, data.groupId);
  });

  // ── Tenant hooks ─────────────────────────────────────────────────────
  //
  // Unlike matchmaking:join above (where sessionId is optional and the
  // player might not have one), a "hosted" action always comes from an
  // already-authenticated connected socket — attachSessionAuth's
  // middleware already ran before this connection ever completed. So
  // requireSession(socket) is the reliable, correct source of tenantId
  // here, not a sessionId-lookup fallback.
  /**
   * 🏢 hosted:submit_group — a tenant's own orchestrating client submits
   * a pre-formed group directly, bypassing the auto-queue entirely.
   *
   * 📥 Takes: `playerIds` — plain player ids, nothing else. 🐛 SECOND
   *   REAL FIX on this handler, not the first attempt's final form:
   *   the ORIGINAL version resolved each id via
   *   `gameStateManager.getRoomByPlayerId(pid)` — broken, only found a
   *   player already IN A ROOM. The FIRST fix required the caller to
   *   supply `socketId` per player directly — also wrong, just
   *   differently: confirmed against a real tenant integration
   *   (beta-gamer.js) that a tenant's own backend server never holds a
   *   socket connection at all — every real call is a plain REST
   *   fetch. A REST caller genuinely cannot supply a live socketId it
   *   was never in a position to know. Fixed for real this time: plain
   *   playerIds, resolved server-side via
   *   `matchmaker.getConnectedPlayer()` — a registry populated the
   *   instant ANY socket authenticates (see this function's own
   *   registerConnection call, above), independent of queue/room/pool
   *   status entirely.
   * 📤 Emits: `hosted:group_submitted` on success, or `error` (code
   *   INVALID_GROUP) if fewer than groupMinSize players were actually
   *   resolved as currently connected.
   */
  socket.on('hosted:submit_group', (data: { playerIds: string[] }) => {
    const tenantId = requireSession(socket)?.tenantId ?? '__no_session__';

    const players: MatchPlayer[] = data.playerIds
      .map((pid) => {
        const conn = matchmaker.getConnectedPlayer(pid);
        return conn ? { playerId: pid, socketId: conn.socketId, username: conn.username, rating: 1 } : null;
      })
      .filter((p): p is MatchPlayer => p !== null);

    if (players.length < config.groupMinSize) {
      socket.emit('error', { message: 'Not enough valid players for group', code: 'INVALID_GROUP' });
      return;
    }

    const group: MatchGroup = {
      id: uuidv4(),
      players,
      rating: 1,
      createdAt: Date.now(),
    };

    matchmaker.submitGroup(game, tenantId, group, config);
    socket.emit('hosted:group_submitted', { groupId: group.id, playerCount: players.length });
  });

  socket.on('hosted:start_match', (data: {
    groupIds: string[];  // which groups from the pool to match
  }) => {
    const tenantId = requireSession(socket)?.tenantId ?? '__no_session__';
    const pool = matchmaker.getPool(game, tenantId);
    const groups = pool.filter(g => data.groupIds.includes(g.id));
    if (groups.length < config.minGroups) {
      socket.emit('error', { message: 'Not enough groups to start match', code: 'NOT_ENOUGH_GROUPS' });
      return;
    }
    matchmaker.startMatch(game, tenantId, groups, config);
    socket.emit('hosted:match_started', { groupCount: groups.length });
  });

  // Explicit, tenant-triggered rebalance of the current hosted pool —
  // same algorithm the auto-queue's starvation fallback uses
  // internally, exposed here so a connected tenant client can invoke it
  // directly instead of it only being reachable via the automatic timer
  // path. See GroupMatchmaker.ts's rebalanceHostedPool docstring for
  // the full reasoning. Deliberately does NOT start anything — the
  // tenant still calls hosted:start_match explicitly afterward with
  // whichever resulting groupIds they want, same "hosted means full
  // control" principle as its two siblings above.
  socket.on('hosted:rebalance_pool', () => {
    const tenantId = requireSession(socket)?.tenantId ?? '__no_session__';
    const result = matchmaker.rebalanceHostedPool(game, tenantId, config);
    if (!result) {
      socket.emit('error', { message: 'Not enough staged players to form a valid match', code: 'INSUFFICIENT_PLAYERS' });
      return;
    }
    socket.emit('hosted:pool_rebalanced', { groups: result });
  });
}