import { Server as SocketIOServer, Socket, Namespace } from 'socket.io';
import { attachSessionAuth, requireSession, requireOwnPlayerId } from '@/lib/socket/session-auth';
import { v4 as uuidv4 } from 'uuid';
import { gameStateManager, registerDisconnectForfeitHook, Player , BaseGameData } from '@/lib/game-engine-multi/GameStateManager';
import { GroupMatchmaker } from '@/lib/game-engine-multi/GroupMatchmakerV2';
import { buildMatchPayload, groupsFromPlayers } from '../shared/multi/group-utils';
import { createGameRoom } from '../shared/multi/room-factory';
import { getMatchConfig } from '../shared/game-configs';
import { safeMarkSessionEnded } from '../shared/lifecycle';
import { registerWebhookRecord } from '../shared/session';
import type { MatchGroup, MatchStartInfo } from '@/lib/gaas/types';
import { registerAbortHook } from '../shared/abort';
import { initialState, buildMatchRecord, DEFAULT_ROWS, DEFAULT_COLS, DEFAULT_WIN_LENGTH, RULES_VERSION } from '@beta-gamer/connect4';
import type { Cell, Disc } from '@beta-gamer/connect4';
import { playMove } from './move';
import { autoColumn, resolveC4Afk } from './afk';
import { startAfkTimer, clearAfkTimer, AfkConfig } from '../shared/multi/afk-timers';
import { registerBaseHandlers, ownsSeat } from '../shared/multi/socket-base';
import { publicPlayers } from '../shared/multi/seat-guards';
import socketEventbus from '@/lib/socket/eventbus';
import type { HostedSubmitGroupPayload, HostedStartMatchPayload, HostedGetPoolPayload, HostedCreateTicketPayload, HostedAddPlayerPayload, HostedPromoteTicketPayload } from '@/lib/socket/eventbus';

const GAME = 'connect4' as const;
const DEFAULT_ELO = 1200;
const DEFAULT_AFK_TIMEOUT_SEC = 90;
const DEFAULT_AFK_WARN_SEC = 30;

/** The AFK limits for a room: the first connected player's session that carries a value wins, the same rule the other games use. */
function resolveRoomC4Afk(sockets: (Socket | null | undefined)[], defaults: { timeoutSeconds: number; warnSeconds: number }) {
  let gameRules: unknown;
  let shared: { timeoutMs?: unknown; warnMs?: unknown } | undefined;
  for (const s of sockets) {
    if (!s) continue;
    const session = requireSession(s);
    if (gameRules === undefined && session?.gameRules) gameRules = session.gameRules;
    if (!shared && session?.afkConfig) shared = session.afkConfig;
  }
  return resolveC4Afk(gameRules, shared, defaults);
}

// Plain JSON only: the rules live in @beta-gamer/connect4 and work on { board, turn } (see ./move.ts),
// so no engine instance is stored in room data or needs rebuilding after a Redis rehydrate.
interface Connect4GameData extends BaseGameData {
  board: Cell[];
  currentPlayer: Disc;
  playerColors: { [playerId: string]: Disc };
  winner: Disc | null;
  winningCells: number[] | null;
  isDraw: boolean;
  lastMove: number | null;
  afkTimeoutEnabled: boolean;
  afkTimeoutSeconds: number;
  afkWarnSeconds: number;
  /** Automatic moves the server may play for a player who sits out the AFK timeout, in a row, before they forfeit (0 = none). */
  maxAutoMoves?: number;
  /** Automatic moves played for each player in a row; a move of their own resets it. */
  autoMoves?: Record<string, number>;
  sessionId?: string;
}

export const initializeConnect4Handlers = (io: SocketIOServer) => {
  const ns = io.of('/connect4');
  attachSessionAuth(ns); // reject handshake before any game:* event can fire

  // What the tenant is sent when a match ends: the columns played and the final state, built by the rules package from the
  // moves so the two always agree. If the stored moves are somehow not a legal game, fall back to what the room holds.
  registerWebhookRecord(GAME, (room) => {
    const moves = room.moveHistory.map((m) => (m as { column: number }).column);
    const built = buildMatchRecord(moves);
    if (built.ok) return { ...built.record };
    console.error(`[${GAME}] stored moves are not a legal game (${built.reason} at move ${built.at}); sending the room's own board`);
    const gd = room.gameData as unknown as Connect4GameData;
    return { moves, snapshot: { rows: DEFAULT_ROWS, cols: DEFAULT_COLS, winLength: DEFAULT_WIN_LENGTH, board: gd.board, turn: gd.currentPlayer }, rulesVersion: RULES_VERSION };
  });

  const afkCfg = (gd: Connect4GameData): AfkConfig => ({
    timeoutMs: gd.afkTimeoutSeconds * 1000,
    warnMs: (gd.afkTimeoutSeconds - gd.afkWarnSeconds) * 1000,
  });

  const emitGameOver = (roomId: string, winner: string | undefined, reason: string, extra?: object) => {
    clearAfkTimer(roomId);
    gameStateManager.endGame(roomId, winner);
    ns.to(roomId).emit('game:over', { winner, reason, ...extra });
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

  // The AFK timeout: while the match allows automatic moves (gameData.maxAutoMoves > 0) and this player has not used them all in a row, the
  // server plays a plain move for them and the game goes on; otherwise they forfeit, as they always did.
  const onAfkForfeit = (roomId: string, loserId: string) => {
    const r = gameStateManager.getRoom(roomId);
    const gd = r?.gameData as Connect4GameData | undefined;
    if (r && gd && (gd.maxAutoMoves ?? 0) > 0 && (gd.autoMoves?.[loserId] ?? 0) < (gd.maxAutoMoves ?? 0)) {
      const column = autoColumn(gd.board, DEFAULT_COLS, r.moveHistory.length);
      if (column !== null && makeMove(roomId, loserId, column, { auto: true }).ok) return;
    }
    const winner = r?.players.find(p => p.id !== loserId);
    emitGameOver(roomId, winner?.id, 'afk_timeout');
  };

  /**
   * Play one move for `playerId`: everything the `game:move` handler does after its socket checks, so the AFK timer's automatic move goes
   * through exactly the same path. Error strings are the ones this server has always sent.
   */
  const makeMove = (roomId: string, playerId: string, column: number, opts: { auto?: boolean } = {}): { ok: true } | { ok: false; error: string } => {
    const room = gameStateManager.getRoom(roomId);
    if (!room) return { ok: false, error: 'Room not found' };
    if (room.state !== 'playing') return { ok: false, error: 'Game is not in progress' };
    const player = room.players[room.currentTurn];
    if (player.id !== playerId) return { ok: false, error: 'Not your turn' };

    const gameData = room.gameData as Connect4GameData;
    const result = playMove(gameData.board, gameData.currentPlayer, column);
    if (!result) return { ok: false, error: 'Invalid move - column full or invalid' };
    const position = result.position;

    // Everything set on the data BEFORE the save: updateGameState copies what it is given.
    const autoMoves = { ...(gameData.autoMoves ?? {}), [playerId]: opts.auto ? (gameData.autoMoves?.[playerId] ?? 0) + 1 : 0 };
    const newGameData: Connect4GameData = { ...gameData, board: result.board, currentPlayer: result.currentPlayer, winner: result.winner, winningCells: result.winningCells, isDraw: result.isDraw, lastMove: position, autoMoves };
    gameStateManager.updateGameState(roomId, newGameData, { column, position, playerId });
    gameStateManager.switchTurn(roomId);

    ns.to(roomId).emit('game:move:made', { column, position, board: newGameData.board, currentTurn: room.currentTurn, moveHistory: room.moveHistory, lastMove: position, ...(opts.auto ? { auto: true } : {}) });
    ns.to(roomId).emit('connect4:afk_warning_cleared');

    if (result.winner || result.isDraw) {
      const winner = result.winner ? Object.keys(gameData.playerColors).find(pid => gameData.playerColors[pid] === result.winner) : undefined;
      emitGameOver(roomId, winner, result.winner ? 'Four in a row!' : 'Board full - Draw', { winningCells: result.winningCells });
      return { ok: true };
    }

    startAfkTimer(roomId, ns, 'connect4:afk_warning', onAfkForfeit, afkCfg(newGameData));
    return { ok: true };
  };

  // ── startRoom — game-specific init only ──────────────────────────────────
  const startRoom = (
    players: Player[],
    sockets: (Socket | null)[],
    sessionId: string | undefined,
    afkTimeoutEnabled: boolean,
    afkTimeoutSeconds: number,
    afkWarnSeconds: number,
    groups?: string[][],
    matchGroups?: MatchGroup[],
    matchInfo?: MatchStartInfo,
  ) => {
    const [player, p2] = players;
    const start = initialState();
    // The AFK limits of THIS match: the tenant's gameRules / afkConfig, bounded, else the numbers passed in (the fixed ones, unchanged).
    const afk = resolveRoomC4Afk(sockets, { timeoutSeconds: afkTimeoutSeconds, warnSeconds: afkWarnSeconds });
    afkTimeoutSeconds = afk.timeoutSeconds; afkWarnSeconds = afk.warnSeconds;

    const initialGameData: Connect4GameData = {
      board: start.board,
      currentPlayer: start.turn,
      playerColors: { [player.id]: 'red', [p2.id]: 'yellow' },
      winner: null,
      winningCells: null,
      isDraw: false,
      lastMove: null,
      afkTimeoutEnabled,
      afkTimeoutSeconds,
      afkWarnSeconds,
      maxAutoMoves: afk.maxAutoMoves,
      autoMoves: {},
    };

    const { room } = createGameRoom({
      game: GAME,
      players,
      sockets,
      groups,
      namespace: ns,
      sessionId,
      initialGameData,
      afk: afkTimeoutEnabled
        ? { event: 'connect4:afk_warning', enabled: true, onForfeit: onAfkForfeit, config: afkCfg(initialGameData) }
        : undefined,
      matchGroups,
      matchInfo,
    });

    // Game-specific game:started emit
    const base = {
      roomId: room.id,
      players: publicPlayers(room.players),
      board: initialGameData.board,
      currentTurn: room.currentTurn,
      rows: start.rows,
      cols: start.cols,
      afkTimeoutEnabled,
      afkTimeoutSeconds,
      afkWarnSeconds,
      maxAutoMoves: afk.maxAutoMoves,
      // Additive: lets a client check its rules package against the server's (old apps ignore it).
      rulesVersion: RULES_VERSION,
    };
    sockets[0]?.emit('game:started', { ...base, playerId: player.id, color: 'red' });
    sockets[1]?.emit('game:started', { ...base, playerId: p2.id, color: 'yellow' });
  };

  // ── Matchmaker ───────────────────────────────────────────────────────────
  const matchmaker = new GroupMatchmaker(
    (_game: string, matchGroups: MatchGroup[], _config: any, info?: MatchStartInfo) => {
      const { players, sockets, groups } = buildMatchPayload(matchGroups, ns);
      const sessionId = matchGroups[0]?.players[0]?.sessionId ?? matchGroups[1]?.players[0]?.sessionId;
      startRoom(players, sockets, sessionId, true, DEFAULT_AFK_TIMEOUT_SEC, DEFAULT_AFK_WARN_SEC, groups, matchGroups, info);
    },
    ns,
  );

  /**
   * 🌐 REST → live-process bridge for the full hosted lifecycle —
   * mirrors checkers'/tictactoe's own copy exactly.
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

    socket.on('matchmaking:join', async (data: {
      username: string; playerId?: string; elo?: number;
      afkTimeoutEnabled?: boolean; afkTimeoutSeconds?: number; afkWarnSeconds?: number;
      sessionId?: string;
    }) => {
      if (data.playerId && !requireOwnPlayerId(socket, data.playerId)) return;
      const playerId = data.playerId || uuidv4();
      const afkTimeoutEnabled = data.afkTimeoutEnabled !== false;
      const afkTimeoutSeconds = data.afkTimeoutSeconds ?? DEFAULT_AFK_TIMEOUT_SEC;
      const afkWarnSeconds = data.afkWarnSeconds ?? DEFAULT_AFK_WARN_SEC;
      const player: Player = { id: playerId, socketId: socket.id, username: data.username, elo: data.elo ?? DEFAULT_ELO };

      // Same tenant-isolation reasoning as every other game's
      // matchmaking:join — see GroupMatchmakerV2.ts's partitionKey
      // docstring. Falls back to a shared sentinel when no sessionId
      // was provided.
      let tenantId = '__no_session__';
      if (data.sessionId) {
        try {
          const { getSessionById } = await import('../../gaas/service');
          const session = await getSessionById(data.sessionId, GAME);
          if (session?.tenantId) tenantId = session.tenantId;
        } catch { }
      }

      matchmaker.joinQueue(GAME, tenantId, { playerId, socketId: socket.id, username: data.username, rating: 1, sessionId: data.sessionId }, getMatchConfig(GAME));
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
      elo?: number; afkTimeoutEnabled?: boolean; afkTimeoutSeconds?: number; afkWarnSeconds?: number;
    }) => {
      if (!requireOwnPlayerId(socket, data.playerId)) return;
      const player: Player = { id: data.playerId, socketId: socket.id, username: data.username, elo: data.elo ?? DEFAULT_ELO };
      let tenantId = '__no_session__';
      if (data.sessionId) {
        try {
          const { getSessionById } = await import('../../gaas/service');
          const session = await getSessionById(data.sessionId, GAME);
          if (session?.tenantId) tenantId = session.tenantId;
        } catch { }
      }
      matchmaker.joinQueue(GAME, tenantId, { playerId: data.playerId, socketId: socket.id, username: data.username, rating: 1, sessionId: data.sessionId }, getMatchConfig(GAME), data.groupId);
    });

    socket.on('game:move', async (data: { roomId: string; column: number; playerId: string }) => {
      const room = gameStateManager.getRoom(data.roomId);
      if (!room) { socket.emit('error', { message: 'Room not found' }); return; }
      if (room.state !== 'playing') { socket.emit('error', { message: 'Game is not in progress' }); return; }
      const player = room.players[room.currentTurn];
      if (!ownsSeat(socket, room, data.playerId)) { socket.emit('error', { message: 'Not your seat' }); return; }
      if (player.id !== data.playerId) { socket.emit('error', { message: 'Not your turn' }); return; }

      const played = makeMove(data.roomId, data.playerId, data.column);
      if (!played.ok) socket.emit('error', { message: played.error });
    });

    /**
     * 🏢 hosted:submit_group / hosted:start_match — mirrored directly
     * from checkers'/tictactoe's own inline copy. connect4's "hosted"
     * flow below (hosted:create) is the same older roomCode-sharing
     * mechanism — a different, pre-existing pattern, unrelated to
     * GroupMatchmaker's tenant-isolated hosted pool.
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
      matchmaker.startMatch(GAME, tenantId, groups, config, {
        origin: 'hosted_socket',
        ...(session?.playerId ? { initiatedBy: { playerId: session.playerId, sessionId: session.sessionId } } : {}),
      });
      socket.emit('hosted:match_started', { groupCount: groups.length });
    });

    socket.on('hosted:create', async (data: { username: string; playerId?: string; sessionId?: string }) => {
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
      const room = gameStateManager.createPrivateRoom(GAME, 2, player, roomCode);
      socket.join(room.id);
      socket.emit('private:created', { roomId: room.id, roomCode, playerId });
      if (data.sessionId) gameStateManager.updateGameState(room.id, { sessionId: data.sessionId });
    });

    socket.on('private:join', async (data: { username: string; playerId?: string; roomCode: string; sessionId?: string; afkTimeoutEnabled?: boolean; afkTimeoutSeconds?: number; afkWarnSeconds?: number }) => {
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
        const sessionId = room.gameData?.sessionId ?? data.sessionId;
        startRoom(
          [host, player2],
          [hostSocket, socket],
          sessionId,
          data.afkTimeoutEnabled !== false,
          data.afkTimeoutSeconds ?? DEFAULT_AFK_TIMEOUT_SEC,
          data.afkWarnSeconds ?? DEFAULT_AFK_WARN_SEC,
          groupsFromPlayers([host, player2]),
        );
      }
    });

    registerBaseHandlers(socket, ns, GAME, emitGameOver, (_s, room) => {
      const gd = room.gameData as Connect4GameData;
      const pid = room.players.find((p: Player) => p.socketId === _s.id)?.id;
      // Board dimensions are fixed (never customized per-room), so they come from the rules
      // package, not from anything stored in the room.
      return { color: gd.playerColors[pid ?? ''], rows: DEFAULT_ROWS, cols: DEFAULT_COLS, rulesVersion: RULES_VERSION };
    }, (socketId) => {
      matchmaker.leaveQueueBySocketId(GAME, socketId);
    });
  });
};