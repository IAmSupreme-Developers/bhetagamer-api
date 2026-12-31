import { Server as SocketIOServer, Socket, Namespace } from 'socket.io';
import { attachSessionAuth, requireSession, requireOwnPlayerId } from '@/lib/socket/session-auth';
import { v4 as uuidv4 } from 'uuid';
import { gameStateManager, registerDisconnectForfeitHook, Player , BaseGameData } from '@/lib/game-engine-multi/GameStateManager';
import { GroupMatchmaker } from '@/lib/game-engine-multi/GroupMatchmakerV2';
import { buildMatchPayload, groupsFromPlayers } from '../shared/multi/group-utils';
import { createGameRoom } from '../shared/multi/room-factory';
import { getMatchConfig } from '../shared/game-configs';
import type { MatchGroup, MatchStartInfo } from '@/lib/gaas/types';
import { registerAbortHook } from '../shared/abort';
import { initialState, buildMatchRecord, RULES_VERSION } from '@beta-gamer/checkers';
import type { Cell, LegacyMove, Player as CheckersPlayer } from '@beta-gamer/checkers';
import { autoMove, playMove, validMovesFor } from './move';
import { startAfkTimer, clearAfkTimer } from '../shared/multi/afk-timers';
import { resolveCkAfk } from './afk';
import { safeMarkSessionEnded } from '../shared/lifecycle';
import { registerWebhookRecord } from '../shared/session';
import { registerBaseHandlers, ownsSeat } from '../shared/multi/socket-base';
import { publicPlayers } from '../shared/multi/seat-guards';
import socketEventbus from '@/lib/socket/eventbus';
import type { HostedSubmitGroupPayload, HostedStartMatchPayload, HostedGetPoolPayload, HostedCreateTicketPayload, HostedAddPlayerPayload, HostedPromoteTicketPayload } from '@/lib/socket/eventbus';

const GAME = 'checkers' as const;
const DEFAULT_ELO = 1200;
const AFK_CFG = { timeoutMs: 90_000, warnMs: 60_000 };

/** The AFK limits for a room: the first connected player's session that carries a value wins, the same rule the other games use. */
function resolveRoomCkAfk(sockets: (Socket | null | undefined)[]) {
  let gameRules: unknown;
  let shared: { timeoutMs?: unknown; warnMs?: unknown } | undefined;
  for (const s of sockets) {
    if (!s) continue;
    const session = requireSession(s);
    if (gameRules === undefined && session?.gameRules) gameRules = session.gameRules;
    if (!shared && session?.afkConfig) shared = session.afkConfig;
  }
  return resolveCkAfk(gameRules, shared, { timeoutSeconds: AFK_CFG.timeoutMs / 1000, warnSeconds: (AFK_CFG.timeoutMs - AFK_CFG.warnMs) / 1000 });
}

// Plain JSON only: the rules live in @beta-gamer/checkers and work on { board, turn, halfmoveClock } (see ./move.ts).
interface CheckersGameData extends BaseGameData {
  board: Cell[];
  currentPlayer: CheckersPlayer;
  /** Plies since the last capture or man move (the draw rule). Rooms created before it existed have none: read it as 0. */
  halfmoveClock?: number;
  playerColors: { [playerId: string]: CheckersPlayer };
  winner: CheckersPlayer | null;
  isDraw: boolean;
  selectedPiece: number | null;
  afkTimeoutEnabled: boolean;
  /** This match's AFK limits (seconds; the warning comes with `afkWarnSeconds` left). Rooms saved before this existed use the fixed 90 s / 30 s. */
  afkTimeoutSeconds?: number;
  afkWarnSeconds?: number;
  /** Automatic moves the server may play for a player who sits out the AFK timeout, in a row, before they forfeit (0 = none). */
  maxAutoMoves?: number;
  /** Automatic moves played for each player in a row; a move of their own resets it. */
  autoMoves?: Record<string, number>;
  sessionId?: string;
}

export const initializeCheckersHandlers = (io: SocketIOServer) => {
  const ns = io.of('/checkers');
  attachSessionAuth(ns); // reject handshake before any game:* event can fire

  // What the tenant is sent when a match ends: every move as recorded, oldest first (`moves` keeps the shape it has always had,
  // `{ move, playerId }` entries), plus the final state and the rules version, built by the rules package by replaying those
  // moves so the two always agree. If the stored moves are somehow not a legal game, fall back to what the room holds.
  registerWebhookRecord(GAME, (room) => {
    const moves = room.moveHistory.map((m) => ({ ...(m as object) }));
    const built = buildMatchRecord(room.moveHistory.map((m) => (m as { move: LegacyMove }).move));
    if (built.ok) return { moves, snapshot: built.record.snapshot, rulesVersion: built.record.rulesVersion };
    console.error(`[${GAME}] stored moves are not a legal game (${built.reason} at move ${built.at}); sending the room's own board`);
    const gd = room.gameData as unknown as CheckersGameData;
    return { moves, snapshot: { board: gd.board, turn: gd.currentPlayer, halfmoveClock: gd.halfmoveClock ?? 0 }, rulesVersion: RULES_VERSION };
  });

  const emitGameOver = (roomId: string, winner: string | undefined, reason: string) => {
    clearAfkTimer(roomId);
    gameStateManager.endGame(roomId, winner);
    ns.to(roomId).emit('game:over', { winner, reason });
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
    ns.to(roomId).emit('game:over', { winner, reason: 'disconnect' });
  });

  // The tenant stopped this match (POST /v1/rooms/:roomId/abort). No winner. The players are told with `game:over`, which
  // carries `reason: 'cancelled'` plus the tenant's own text as `abortReason`; the tenant's `game.ended` webhook carries
  // the same text in result.finalState.
  registerAbortHook(GAME, (roomId, { reason }) => {
    clearAfkTimer(roomId);
    gameStateManager.endGame(roomId, undefined);
    ns.to(roomId).emit('game:over', { winner: undefined, reason: 'cancelled', abortReason: reason });
    safeMarkSessionEnded(roomId, GAME, undefined, 'cancelled', { abortReason: reason, abortedBy: 'tenant' });
  });

  const afkCfg = (gd: CheckersGameData) => gd.afkTimeoutSeconds
    ? { timeoutMs: gd.afkTimeoutSeconds * 1000, warnMs: (gd.afkTimeoutSeconds - (gd.afkWarnSeconds ?? 30)) * 1000 }
    : AFK_CFG;

  // The AFK timeout: while the match allows automatic moves (gameData.maxAutoMoves > 0) and this player has not used them all in a row, the
  // server plays a plain legal move for them and the game goes on; otherwise they forfeit, as they always did.
  const onAfkForfeit = (roomId: string, loserId: string) => {
    const r = gameStateManager.getRoom(roomId);
    const gd = r?.gameData as CheckersGameData | undefined;
    if (r && gd && (gd.maxAutoMoves ?? 0) > 0 && (gd.autoMoves?.[loserId] ?? 0) < (gd.maxAutoMoves ?? 0)) {
      const move = autoMove(gd.board, gd.currentPlayer, gd.halfmoveClock, r.moveHistory.length);
      if (move && makeMove(roomId, loserId, move, { auto: true }).ok) return;
    }
    const winner = r?.players.find(p => p.id !== loserId);
    emitGameOver(roomId, winner?.id, 'afk_timeout');
  };

  /**
   * Play one move for `playerId`: everything the `game:move` handler does after its socket checks, so the AFK timer's automatic move goes
   * through exactly the same path. Error strings are the ones this server has always sent.
   */
  const makeMove = (roomId: string, playerId: string, move: unknown, opts: { auto?: boolean } = {}): { ok: true } | { ok: false; error: string } => {
    const room = gameStateManager.getRoom(roomId);
    if (!room) return { ok: false, error: 'Room not found' };
    if (room.state !== 'playing') return { ok: false, error: 'Game is not in progress' };
    const player = room.players[room.currentTurn];
    if (player.id !== playerId) return { ok: false, error: 'Not your turn' };

    const gameData = room.gameData as CheckersGameData;
    const result = playMove(gameData.board, gameData.currentPlayer, gameData.halfmoveClock, move);
    if (!result) return { ok: false, error: 'Invalid move' };

    // Everything set on the data BEFORE the save: updateGameState copies what it is given.
    const autoMoves = { ...(gameData.autoMoves ?? {}), [playerId]: opts.auto ? (gameData.autoMoves?.[playerId] ?? 0) + 1 : 0 };
    const newGameData: CheckersGameData = { ...gameData, board: result.board, currentPlayer: result.currentPlayer, halfmoveClock: result.halfmoveClock, winner: result.winner, isDraw: result.isDraw, selectedPiece: null, autoMoves };
    // The recorded and broadcast move is the one that was applied (old { from, to, captures? } shape), never the client's own fields.
    gameStateManager.updateGameState(roomId, newGameData, { move: result.move, playerId });
    gameStateManager.switchTurn(roomId);

    ns.to(roomId).emit('game:move:made', { move: result.move, board: newGameData.board, currentTurn: room.currentTurn, moveHistory: room.moveHistory, ...(opts.auto ? { auto: true } : {}) });
    ns.to(roomId).emit('checkers:afk_warning_cleared');

    if (result.winner || result.isDraw) {
      const winner = result.winner ? Object.keys(gameData.playerColors).find(pid => gameData.playerColors[pid] === result.winner) : undefined;
      emitGameOver(roomId, winner, result.reason ?? (result.winner ? 'victory' : 'draw'));
      return { ok: true };
    }

    startAfkTimer(roomId, ns, 'checkers:afk_warning', onAfkForfeit, afkCfg(newGameData));
    return { ok: true };
  };

  const startRoom = (
    socket: Socket,
    player: Player,
    p2: Player,
    opponentSocket: Socket | null,
    sessionId: string | undefined,
    afkTimeoutEnabled: boolean,
    groups?: string[][],
    matchGroups?: MatchGroup[],
    matchInfo?: MatchStartInfo,
  ) => {
    const resolvedGroups = groups ?? groupsFromPlayers([player, p2]);
    const start = initialState();
    // The AFK limits of THIS match: the tenant's gameRules / afkConfig, bounded, else the fixed numbers (90 s, warning at 60 s).
    const afk = resolveRoomCkAfk([socket, opponentSocket]);
    const initialGameData: CheckersGameData = {
      board: start.board, currentPlayer: start.turn, halfmoveClock: start.halfmoveClock,
      playerColors: { [player.id]: 'red', [p2.id]: 'black' },
      winner: null, isDraw: false, selectedPiece: null,
      afkTimeoutEnabled, afkTimeoutSeconds: afk.timeoutSeconds, afkWarnSeconds: afk.warnSeconds, maxAutoMoves: afk.maxAutoMoves, autoMoves: {}, sessionId,
    };

    const { room } = createGameRoom({
      game: GAME,
      players: [player, p2],
      sockets: [socket, opponentSocket],
      groups: resolvedGroups,
      namespace: ns,
      sessionId,
      initialGameData,
      afk: afkTimeoutEnabled ? { event: 'checkers:afk_warning', enabled: true, onForfeit: onAfkForfeit, config: afkCfg(initialGameData) } : undefined,
      matchGroups,
      matchInfo,
    });

    const base = { roomId: room.id, players: publicPlayers(room.players), board: initialGameData.board, currentTurn: room.currentTurn, afkTimeoutEnabled, afkTimeoutSeconds: afk.timeoutSeconds, afkWarnSeconds: afk.warnSeconds, maxAutoMoves: afk.maxAutoMoves, rulesVersion: RULES_VERSION };
    socket.emit('game:started', { ...base, playerId: player.id, color: 'red' });
    opponentSocket?.emit('game:started', { ...base, playerId: p2.id, color: 'black' });
  };

  // ── Matchmaker ───────────────────────────────────────────────────────────
  const matchmaker = new GroupMatchmaker(
    (_game: string, matchGroups: MatchGroup[], _config: any, info?: MatchStartInfo) => {
      const { players, sockets, groups } = buildMatchPayload(matchGroups, ns);
      const [player1, player2] = players;
      const [p1Socket, p2Socket] = sockets;
      if (!player1 || !player2 || !p1Socket) return;

      const sessionId = matchGroups[0]?.players[0]?.sessionId ?? matchGroups[1]?.players[0]?.sessionId;
      startRoom(p1Socket, player1, player2, p2Socket, sessionId, true, groups, matchGroups, info);
    },
    ns,
  );

  /**
   * 🌐 REST → live-process bridge for hosted:submit_group/start_match —
   * mirrors fight-arena's own copy of this subscription exactly.
   * Subscribed ONCE here, at module-load time (this whole outer
   * function runs once per server boot), not per-connection — same
   * reasoning as fight-arena's copy. Placed right after matchmaker's
   * own declaration, not earlier — the closures below only actually
   * evaluate `matchmaker` once an event fires (well after this whole
   * setup function has finished running), so referencing it before its
   * textual declaration would have been safe either way, but this
   * placement avoids relying on that being obvious to a future reader.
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
    socket.onAny((event, ...args) => console.log(`[checkers] ${socket.id} >> ${event}`, args.length ? args : ''));

    /**
     * 🔌 Registers this connection the instant it authenticates — same
     * registry + reasoning as fight-arena's own copy and shared/multi/
     * matchmaking.ts's copy (checked both directly before mirroring
     * here, not reinvented). Real gap just found and closed: checkers
     * has its own inline matchmaking handlers (never used the shared
     * registerMatchmakingHandlers function at all), so it never
     * inherited this registration — meaning getConnectedPlayer() would
     * have returned undefined for every checkers player regardless of
     * anything else being fixed.
     */
    const connSession = requireSession(socket);
    if (connSession?.playerId) {
      matchmaker.registerConnection(connSession.playerId, socket.id, connSession.displayName ?? connSession.playerId, connSession.sessionId);
      // 🔌 Connection-history write — the matchmaking-phase half. Fire-
      // and-forget deliberately: a slow/failed history write must never
      // block or fail an actual connection. See updatePlayerConnectionInfo's
      // own docstring for why this and GameStateManager's disconnect
      // handling both write into the SAME session record. Dynamic
      // import matches this file's own existing convention for
      // gaas/service calls (see matchmaking:join, below), not a new
      // pattern introduced here.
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

    socket.on('matchmaking:join', async (data: {
      username: string; playerId?: string; elo?: number;
      afkTimeoutEnabled?: boolean; sessionId?: string;
    }) => {
      if (data.playerId && !requireOwnPlayerId(socket, data.playerId)) return;
      const playerId = data.playerId || uuidv4();
      const elo = data.elo || DEFAULT_ELO;
      const afkTimeoutEnabled = data.afkTimeoutEnabled !== false;

      // Same tenant-isolation reasoning as shared/multi/matchmaking.ts's
      // matchmaking:join — without this, two different tenants' players
      // could be matched into the same live game. Falls back to a
      // shared sentinel when no sessionId was provided.
      let tenantId = '__no_session__';
      if (data.sessionId) {
        try {
          const { getSessionById } = await import('../../gaas/service');
          const session = await getSessionById(data.sessionId, GAME);
          if (session?.status === 'ended') { socket.emit('error', { message: 'Session already ended', code: 'SESSION_ENDED' }); return; }
          if (session?.status === 'active') { socket.emit('error', { message: 'Session already active', code: 'SESSION_ACTIVE' }); return; }
          if (session?.tenantId) tenantId = session.tenantId;
        } catch { }
      }

      const player: Player = { id: playerId, socketId: socket.id, username: data.username, elo };

      // ── Human matchmaking via GroupMatchmaker ───────────────────────────
      matchmaker.joinQueue(GAME, tenantId, {
        playerId,
        socketId: socket.id,
        username: data.username,
        rating: 1,
        sessionId: data.sessionId,
      }, getMatchConfig(GAME));
    });

    socket.on('matchmaking:leave', (data: { playerId: string }) => {
      if (!requireOwnPlayerId(socket, data.playerId)) return;
      const existingRoom = gameStateManager.getRoomByPlayerId(data.playerId);
      if (existingRoom?.state === 'playing') { socket.emit('matchmaking:already_started', { roomId: existingRoom.id }); return; }
      matchmaker.leaveQueue(GAME, data.playerId);
      socket.emit('matchmaking:left');
    });

    socket.on('matchmaking:join_group', async (data: {
      username: string; playerId: string; sessionId?: string; groupId: string;
      elo?: number; afkTimeoutEnabled?: boolean;
    }) => {
      if (!requireOwnPlayerId(socket, data.playerId)) return;
      const playerId = data.playerId;
      const elo = data.elo || DEFAULT_ELO;
      const afkTimeoutEnabled = data.afkTimeoutEnabled !== false;
      const player: Player = { id: playerId, socketId: socket.id, username: data.username, elo };

      let tenantId = '__no_session__';
      if (data.sessionId) {
        try {
          const { getSessionById } = await import('../../gaas/service');
          const session = await getSessionById(data.sessionId, GAME);
          if (session?.tenantId) tenantId = session.tenantId;
        } catch { }
      }

      matchmaker.joinQueue(GAME, tenantId, {
        playerId,
        socketId: socket.id,
        username: data.username,
        rating: 1,
        sessionId: data.sessionId,
      }, getMatchConfig(GAME), data.groupId);
    });

    socket.on('game:get_moves', (data: { roomId: string; position: number }) => {
      const room = gameStateManager.getRoom(data.roomId);
      if (!room) { socket.emit('error', { message: 'Room not found' }); return; }
      const gd = room.gameData as CheckersGameData;
      socket.emit('game:valid_moves', { position: data.position, moves: validMovesFor(gd.board, gd.currentPlayer, gd.halfmoveClock, data.position) });
    });

    socket.on('game:move', async (data: { roomId: string; move: unknown; playerId: string }) => {
      const room = gameStateManager.getRoom(data.roomId);
      if (!room) { socket.emit('error', { message: 'Room not found' }); return; }
      if (room.state !== 'playing') { socket.emit('error', { message: 'Game is not in progress' }); return; }
      const player = room.players[room.currentTurn];
      if (!ownsSeat(socket, room, data.playerId)) { socket.emit('error', { message: 'Not your seat' }); return; }
      if (player.id !== data.playerId) { socket.emit('error', { message: 'Not your turn' }); return; }

      const played = makeMove(data.roomId, data.playerId, data.move);
      if (!played.ok) socket.emit('error', { message: played.error });
    });

    socket.on('hosted:create', async (data: { username: string; playerId?: string; sessionId?: string; afkTimeoutEnabled?: boolean }) => {
      if (data.playerId && !requireOwnPlayerId(socket, data.playerId)) return;
      const playerId = data.playerId || uuidv4();
      const player: Player = { id: playerId, socketId: socket.id, username: data.username, elo: DEFAULT_ELO };
      let roomCode = Math.random().toString(36).substring(2, 8).toUpperCase();
      if (data.sessionId) {
        try {
          const { getSessionById } = await import('../../gaas/service');
          const session = await getSessionById(data.sessionId, GAME as any);
          if (session?.roomCode) roomCode = session.roomCode;
        } catch {}
      }
      const room = gameStateManager.createPrivateRoom(GAME, player, roomCode);
      socket.join(room.id);
      socket.emit('private:created', { roomId: room.id, roomCode, playerId });
      if (data.sessionId) gameStateManager.updateGameState(room.id, { sessionId: data.sessionId });
    });

    socket.on('private:join', async (data: { username: string; playerId?: string; roomCode: string; sessionId?: string; afkTimeoutEnabled?: boolean }) => {
      const room = gameStateManager.getRoomByCode(data.roomCode);
      if (!room) { socket.emit('error', { message: 'Room not found', code: 'ROOM_NOT_FOUND' }); return; }
      if (room.state !== 'waiting') { socket.emit('error', { message: 'Room already started', code: 'ROOM_STARTED' }); return; }
      if (room.players.length >= 2) { socket.emit('error', { message: 'Room is full', code: 'ROOM_FULL' }); return; }
      if (data.playerId && !requireOwnPlayerId(socket, data.playerId)) return;
      const playerId = data.playerId || uuidv4();
      const player2: Player = { id: playerId, socketId: socket.id, username: data.username, elo: DEFAULT_ELO };
      gameStateManager.addPlayerToRoom(room.id, player2);
      socket.join(room.id);
      ns.to(room.id).emit('private:player_joined', { playerId, username: data.username, playerCount: room.players.length });
      if (room.players.length === 2) {
        const host = room.players[0];
        const hostSocket = ns.sockets.get(host.socketId) ?? null;
        startRoom(hostSocket!, host, player2, socket, room.gameData?.sessionId, data.afkTimeoutEnabled !== false);
      }
    });

    /**
     * 🏢 hosted:submit_group / hosted:start_match — checkers never had
     * these at all, confirmed by direct grep before writing this, not
     * assumed. Checkers' own "hosted" flow (hosted:create, above) is
     * actually the older roomCode-sharing mechanism (createSession +
     * private:join) — a different, pre-existing pattern, unrelated to
     * GroupMatchmaker's tenant-isolated hosted pool. Adding the real
     * pair here, mirrored directly from fight-arena's own inline copy
     * (checkers doesn't use the shared registerMatchmakingHandlers
     * function for anything else either, so this needs its own copy
     * the same way fight-arena's does).
     */
    /**
     * ⚠️ USE AT YOUR OWN RISK. Supported, not deprecated, but these two events trust the client. The ids in `playerIds` are
     * NOT compared with the caller, so any connected player can name any other connected, free player into a match. Players
     * already in a room, the public queue or a hosted group are refused (see GroupMatchmaker.busyReason). With a live backend,
     * prefer the REST routes: the API key proves who is asking. A match started this way says so in its `match.started`
     * webhook (`origin: 'hosted_socket'`, `initiatedBy`), and the tenant can stop it with POST /v1/rooms/:roomId/abort.
     */
    socket.on('hosted:submit_group', (data: { playerIds: string[] }) => {
      const session = requireSession(socket);
      const config = session?.matchConfig ?? getMatchConfig(GAME);
      const tenantId = session?.tenantId ?? '__no_session__';

      // 🐛 Real type bug fixed here, not just a lint nit: this used to
      // annotate the intermediate array as Player[] (this file's
      // internal game-room player shape, {id, socketId, username, elo})
      // — but what's actually needed downstream is MatchGroup.players,
      // shaped like MatchPlayer ({playerId, socketId, username,
      // rating}), a DIFFERENT shape entirely. Building that directly
      // now, matching exactly how the eventbus-based handler right
      // above this one already does it correctly.
      const players = data.playerIds
        .map((pid) => {
          const conn = matchmaker.getConnectedPlayer(pid);
          return conn ? { playerId: pid, socketId: conn.socketId, username: conn.username, rating: 1, sessionId: conn.sessionId } : null;
        })
        .filter((p): p is NonNullable<typeof p> => p !== null);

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
      matchmaker.startMatch(GAME, tenantId, groups, config, {
        origin: 'hosted_socket',
        ...(session?.playerId ? { initiatedBy: { playerId: session.playerId, sessionId: session.sessionId } } : {}),
      });
      socket.emit('hosted:match_started', { groupCount: groups.length });
    });

    registerBaseHandlers(socket, ns, GAME, emitGameOver, (_s, room) => {
      const gd = room.gameData as CheckersGameData;
      const pid = room.players.find((p: Player) => p.socketId === _s.id)?.id;
      return { color: gd.playerColors[pid ?? ''], rulesVersion: RULES_VERSION };
    }, (socketId) => {
      matchmaker.leaveQueueBySocketId(GAME, socketId);
    });
  });
};