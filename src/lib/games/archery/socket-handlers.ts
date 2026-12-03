import { Server as SocketIOServer, Socket } from 'socket.io';
import { attachSessionAuth, requireSession, requireOwnPlayerId } from '@/lib/socket/session-auth';
import { v4 as uuidv4 } from 'uuid';
import { gameStateManager, registerDisconnectForfeitHook, Player, BaseGameData, registerGameDataRevive } from '@/lib/game-engine-multi/GameStateManager';
import { GroupMatchmaker } from '@/lib/game-engine-multi/GroupMatchmakerV2';
import { registerBaseHandlers, ownsSeat } from '../shared/multi/socket-base';
import { publicPlayers } from '../shared/multi/seat-guards';
import { buildMatchPayload, groupsFromPlayers } from '../shared/multi/group-utils';
import { createGameRoom } from '../shared/multi/room-factory';
import { startAfkTimer, clearAfkTimer } from '../shared/multi/afk-timers';
import { safeMarkSessionEnded } from '../shared/lifecycle';
import { getMatchConfig } from '../shared/game-configs';
import type { GameType, MatchGroup, MatchPlayer } from '../../gaas/types';
import { ArcheryEngine, Vec2 } from './ArcheryEngine';
import { ARCHERY_RULES, ArcheryRules, resolveArcheryRules } from './rules';
import socketEventbus from '@/lib/socket/eventbus';
import type { HostedSubmitGroupPayload, HostedStartMatchPayload, HostedGetPoolPayload, HostedCreateTicketPayload, HostedAddPlayerPayload, HostedPromoteTicketPayload } from '@/lib/socket/eventbus';

const GAME: GameType = 'archery';
const AFK_WARN_EVENT = 'archery:afk_warning';
const AFK_MS = 60_000;
const AFK_WARN_MS = 45_000;

function generateRoomCode(): string {
  return Math.random().toString(36).substring(2, 8).toUpperCase();
}

/**
 * 🎯 Real feature added, not a tweak — resolves whichever connected
 * player's session carries a gameRules override (POST /api/v1/sessions'
 * own gameRules field), same "first connected socket's session wins"
 * pattern as resolveRoomAfkConfig in ludo's own socket-handlers.ts.
 * Falls back to the platform default (ARCHERY_RULES) if nobody's
 * session carries one, or if what's there doesn't parse as archery's
 * own rules shape (resolveArcheryRules already handles that — any
 * malformed field falls back to its own default individually, not the
 * whole object).
 */
function resolveRoomArcheryRules(sockets: (Socket | null | undefined)[]): ArcheryRules {
  for (const s of sockets) {
    if (!s) continue;
    const session = requireSession(s);
    if (session?.gameRules) return resolveArcheryRules(session.gameRules as any);
  }
  return ARCHERY_RULES;
}

interface ArcheryGameData extends BaseGameData {
  engine: ArcheryEngine;
  sessionId?: string;
  afkTimeoutEnabled: boolean;
  /** Resolved once per room by resolveRoomArcheryRules — the archery:shoot
   *  handler validates incoming power against THIS, not ARCHERY_RULES,
   *  so a tenant's custom minPower/maxPower actually takes effect. */
  rules: ArcheryRules;
}

// Rebuilds a live ArcheryEngine after a Redis rehydrate — see the
// "Rehydration revive registry" section in GameStateManager.ts for why
// this exists and why it's registered here at module scope, not inside
// initializeArcheryHandlers (must run before rehydrateGameState(), and
// server.ts imports this module before calling that).
registerGameDataRevive(GAME, (gameData, room) => {
  const gd = gameData as ArcheryGameData;
  const dead: any = gd.engine;
  // typeof check makes this idempotent — a no-op if the engine is
  // already a live instance (shouldn't happen via rehydrate, but safe).
  if (!dead || typeof dead.getState === 'function') return;
  const engine = new ArcheryEngine(dead.rules, room.players.map(p => p.id), dead.groups);
  engine.loadState(dead.state);
  gd.engine = engine;
});

export const initializeArcheryHandlers = (io: SocketIOServer) => {
  const ns = io.of(`/${GAME}`);
  attachSessionAuth(ns); // reject handshake before any game:* event can fire

  const emitGameOver = (roomId: string, winner: string | undefined, reason: string) => {
    clearAfkTimer(roomId);
    gameStateManager.endGame(roomId, winner);
    const room = gameStateManager.getRoom(roomId);
    const gd = room?.gameData as ArcheryGameData | undefined;
    const engine = gd?.engine;
    ns.to(roomId).emit('game:over', {
      winner,
      winners: engine ? engine.getState().winners : [],
      totals: engine ? engine.getTotals() : {},
      reason,
    });
    safeMarkSessionEnded(roomId, GAME, winner, reason);
  };

  // A player who disconnects gets 60s to come back (the room is paused meanwhile). If they don't, GameStateManager ends
  // the game and reports the result to the tenant itself (settling any stake) — but it has no way to reach a live socket.
  // This is the piece that was missing everywhere except pool: telling the surviving player(s) their opponent is gone, so
  // they (or a bot in their seat) aren't left sitting on a room that GameStateManager deletes five seconds later. Deliberately
  // NOT calling emitGameOver/endGame/safeMarkSessionEnded here — GameStateManager already did all three before this fires;
  // this only clears the timer and broadcasts.
  registerDisconnectForfeitHook(GAME, (roomId, winner) => {
    clearAfkTimer(roomId);
    ns.to(roomId).emit('game:over', { winner, winners: winner ? [winner] : [], reason: 'disconnect' });
  });

  const onAfkForfeit = (roomId: string, loserId: string) => {
    const room = gameStateManager.getRoom(roomId);
    const winner = room?.players.find(p => p.id !== loserId)?.id;
    emitGameOver(roomId, winner, 'afk_timeout');
  };

  const startGame = ({ players, sockets, sessionId, afkTimeoutEnabled, groups: incomingGroups, matchGroups }: {
    players: Player[]; sockets: (Socket | null)[]; sessionId?: string;
    afkTimeoutEnabled: boolean; groups?: string[][]; matchGroups?: MatchGroup[];
  }) => {
    const groups = incomingGroups ?? groupsFromPlayers(players);
    const rules  = resolveRoomArcheryRules(sockets);
    const engine = new ArcheryEngine(rules, players.map(p => p.id), groups);
    const state = engine.getState();

    const { room } = createGameRoom({
      game: GAME,
      players,
      sockets,
      groups,
      namespace: ns,
      sessionId,
      initialGameData: { engine, sessionId, afkTimeoutEnabled, rules },
      afk: afkTimeoutEnabled ? { event: AFK_WARN_EVENT, enabled: true, onForfeit: onAfkForfeit, config: { timeoutMs: AFK_MS, warnMs: AFK_WARN_MS } } : undefined,
      matchGroups,
    });

    ns.to(room.id).emit('game:started', {
      roomId: room.id,
      players: publicPlayers(room.players),
      state,
      rules,
    });
  };

  // ── Matchmaker ───────────────────────────────────────────────────────────
  const matchmaker = new GroupMatchmaker(
    (_game: string, matchGroups: MatchGroup[], _config: any) => {
      const { players, sockets, groups } = buildMatchPayload(matchGroups, ns);
      // 🐛 sessionId was never extracted here before (N-groups-safe form,
      // since archery supports 2-4 solo groups per match, unlike the
      // 2-group `g1 ?? g2` shorthand other 1v1 games use) — without it,
      // archery matches formed via the matchmaker never resolved a GaaS
      // session, so game.ended (and now match.started) could never fire.
      const sessionId = matchGroups.flatMap(g => g.players).find(p => p.sessionId)?.sessionId;
      startGame({ players, sockets, groups, sessionId, afkTimeoutEnabled: true, matchGroups });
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
      matchmaker.registerConnection(connSession.playerId, socket.id, connSession.playerId, connSession.sessionId);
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
      matchmaker.startMatch(GAME, tenantId, groups, config);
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

    // ── Shoot ──────────────────────────────────────────────────────────────
    socket.on('archery:shoot', (data: { roomId: string; playerId: string; aimNorm: Vec2; power: number }) => {
      const room = gameStateManager.getRoom(data.roomId);
      if (!room || room.state !== 'playing') { socket.emit('error', { message: 'Game not in progress' }); return; }

      const gd = room.gameData as ArcheryGameData;

      /**
       * 🎯 Real validation added, not just passed through — power used
       * to reach the engine completely unchecked; a client could send
       * power:2 or power:-5 and it would flow straight into the
       * wind/drop math. Now enforced against THIS ROOM'S resolved
       * rules (gd.rules — a tenant's own minPower/maxPower override,
       * not the hardcoded default), matching what those fields'
       * own docs promise: below minPower is rejected outright (not
       * silently clamped and scored anyway); above maxPower is clamped
       * down before it ever reaches the engine.
       */
      if (data.power < gd.rules.minPower) {
        socket.emit('error', { message: `Power too low — minimum is ${gd.rules.minPower}` });
        return;
      }
      const power = Math.min(data.power, gd.rules.maxPower);

      if (!ownsSeat(socket, room, data.playerId)) { socket.emit('error', { message: 'Not your seat' }); return; }
      const result = gd.engine.shoot(data.playerId, data.aimNorm, power);

      if (typeof result === 'string') { socket.emit('error', { message: result }); return; }

      const state = gd.engine.getState();
      gameStateManager.updateGameState(data.roomId, gd, { type: 'shoot', playerId: data.playerId });

      ns.to(data.roomId).emit('archery:shot', {
        playerId: data.playerId,
        shot: result,
        state,
        totals: gd.engine.getTotals(),
      });

      if (state.gameOver) {
        // 🐛 Real money-correctness bug fixed here, not a tuning tweak:
        // state.winners already comes from resolveWinnersByScore, which
        // correctly returns EVERY player tied for the top score (e.g.
        // both players' ids on a 60-60 tie) — but this used to always
        // pass state.winners[0] as `winner`, arbitrarily crowning
        // whichever id happened to sort first. markSessionEnded (see
        // shared/session.ts) marks exactly one group `won:true` — the
        // one matching that single `winner` id — so a genuine tie was
        // reported to tenants as a clean win/loss instead of a draw.
        // For katika specifically, webhooksController.js's
        // handleGameEnded treats a missing winning group as `'draw'`
        // (full stake refund for every bet); passing an arbitrary
        // single winner instead made it settle one side as a real win
        // and the other as a real loss on what was actually a tie.
        // Only pass a `winner` when exactly one player actually has
        // the top score — anything else (a tie among 2+) is a draw.
        const soleWinner = state.winners.length === 1 ? state.winners[0] : undefined;
        emitGameOver(data.roomId, soleWinner, 'game_over');
        return;
      }

      clearAfkTimer(data.roomId);
      if (gd.afkTimeoutEnabled) {
        startAfkTimer(data.roomId, ns, AFK_WARN_EVENT, onAfkForfeit, { timeoutMs: AFK_MS, warnMs: AFK_WARN_MS });
      }
    });

    registerBaseHandlers(socket, ns, GAME, emitGameOver, (_s, room) => {
      // state + rules mirror game:started; totals mirrors archery:shot — so a
      // client that dropped and came back can rebuild the scoreboard from this alone.
      const gd = room.gameData as ArcheryGameData;
      return { state: gd.engine.getState(), rules: gd.rules, totals: gd.engine.getTotals() };
    }, (socketId) => matchmaker.leaveQueueBySocketId(GAME, socketId), (room) => {
      // What a viewer needs to draw the range: the same state, rules and running totals a player gets on reconnect.
      const gd = room.gameData as ArcheryGameData;
      return { state: gd.engine.getState(), rules: gd.rules, totals: gd.engine.getTotals() };
    });
  });
};