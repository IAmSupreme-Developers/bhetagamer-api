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
import { initialState, buildMatchRecord, RULES_VERSION } from '@beta-gamer/tictactoe';
import type { Cell, Mark } from '@beta-gamer/tictactoe';
import { playMove } from './move';
import { autoCell, resolveTttAfk } from './afk';
import { startAfkTimer, clearAfkTimer, AfkConfig } from '../shared/multi/afk-timers';
import { safeMarkSessionEnded } from '../shared/lifecycle';
import { registerWebhookRecord } from '../shared/session';
import { registerBaseHandlers, ownsSeat } from '../shared/multi/socket-base';
import { publicPlayers } from '../shared/multi/seat-guards';
import socketEventbus from '@/lib/socket/eventbus';
import type { HostedSubmitGroupPayload, HostedStartMatchPayload, HostedGetPoolPayload, HostedCreateTicketPayload, HostedAddPlayerPayload, HostedPromoteTicketPayload } from '@/lib/socket/eventbus';

const GAME = 'tictactoe' as const;
const DEFAULT_ELO = 1200;
const DEFAULT_AFK_TIMEOUT_SEC = 60;
const DEFAULT_AFK_WARN_SEC = 20;

/**
 * TicTacToe room state — stored in gameData.
 *
 * Plain JSON only: the rules live in @beta-gamer/tictactoe and work on { board, turn }
 * (see ./move.ts), so no engine instance is ever stored or needs rebuilding.
 */
interface TicTacToeGameData extends BaseGameData {
  board: Cell[];
  currentPlayer: Mark;
  playerMarks: { [playerId: string]: Mark };
  winner: Mark | null;
  winningLine: number[] | null;
  isDraw: boolean;
  afkTimeoutEnabled: boolean;
  afkTimeoutSeconds: number;
  afkWarnSeconds: number;
  /** Automatic moves the server may play for a player who sits out the AFK timeout, in a row, before they forfeit (0 = none). */
  maxAutoMoves?: number;
  /** Automatic moves played for each player in a row; a move of their own resets it. */
  autoMoves?: Record<string, number>;
  sessionId?: string;
}

/** The AFK limits for a room: the first connected player's session that carries a value wins, the same rule the other games use. */
function resolveRoomTttAfk(sockets: (Socket | null | undefined)[], defaults: { timeoutSeconds: number; warnSeconds: number }) {
  let gameRules: unknown;
  let shared: { timeoutMs?: unknown; warnMs?: unknown } | undefined;
  for (const s of sockets) {
    if (!s) continue;
    const session = requireSession(s);
    if (gameRules === undefined && session?.gameRules) gameRules = session.gameRules;
    if (!shared && session?.afkConfig) shared = session.afkConfig;
  }
  return resolveTttAfk(gameRules, shared, defaults);
}

export const initializeTicTacToeHandlers = (io: SocketIOServer) => {
  const ns = io.of('/tictactoe');
  attachSessionAuth(ns); // reject handshake before any game:* event can fire

  // What the tenant is sent when a match ends: the cells played and the final state, built by the rules package from the
  // moves so the two always agree. If the stored moves are somehow not a legal game, fall back to what the room holds.
  registerWebhookRecord(GAME, (room) => {
    const moves = room.moveHistory.map((m) => (m as { position: number }).position);
    const built = buildMatchRecord(moves);
    if (built.ok) return { ...built.record };
    console.error(`[${GAME}] stored moves are not a legal game (${built.reason} at move ${built.at}); sending the room's own board`);
    const gd = room.gameData as unknown as TicTacToeGameData;
    return { moves, snapshot: { board: gd.board, turn: gd.currentPlayer }, rulesVersion: RULES_VERSION };
  });

  const afkCfg = (gd: TicTacToeGameData): AfkConfig => ({
    timeoutMs: gd.afkTimeoutSeconds * 1000,
    warnMs: (gd.afkTimeoutSeconds - gd.afkWarnSeconds) * 1000,
  });

  const emitGameOver = (roomId: string, winner: string | undefined, reason: string, extra?: object) => {
    clearAfkTimer(roomId);
    gameStateManager.endGame(roomId, winner);
    ns.to(roomId).emit('game:over', { winner, reason, ...extra });
    safeMarkSessionEnded(roomId, GAME, winner, reason);
  };

  const startRoom = (
    socket: Socket,
    player: Player,
    p2: Player,
    opponentSocket: Socket | null,
    sessionId: string | undefined,
    afkTimeoutEnabled: boolean,
    afkTimeoutSeconds: number,
    afkWarnSeconds: number,
    matchGroups?: MatchGroup[],
    matchInfo?: MatchStartInfo,
  ) => {
    const start = initialState();
    // The AFK limits of THIS match: the tenant's gameRules / afkConfig, bounded, else the numbers passed in (the fixed ones, unchanged).
    const afk = resolveRoomTttAfk([socket, opponentSocket], { timeoutSeconds: afkTimeoutSeconds, warnSeconds: afkWarnSeconds });
    afkTimeoutSeconds = afk.timeoutSeconds; afkWarnSeconds = afk.warnSeconds;
    const initialGameData: TicTacToeGameData = {
      board: start.board, currentPlayer: start.turn,
      playerMarks: { [player.id]: 'X', [p2.id]: 'O' },
      winner: null, winningLine: null, isDraw: false,
      afkTimeoutEnabled, afkTimeoutSeconds, afkWarnSeconds, maxAutoMoves: afk.maxAutoMoves, autoMoves: {}, sessionId,
    };

    const { room } = createGameRoom({
      game: GAME,
      players: [player, p2],
      sockets: [socket, opponentSocket],
      groups: groupsFromPlayers([player, p2]),
      namespace: ns,
      sessionId,
      initialGameData,
      afk: afkTimeoutEnabled
        ? { event: 'tictactoe:afk_warning', enabled: true, onForfeit: onAfkForfeit, config: afkCfg(initialGameData) }
        : undefined,
      matchGroups,
      matchInfo,
    });

    const base = { roomId: room.id, players: publicPlayers(room.players), board: initialGameData.board, currentTurn: room.currentTurn, afkTimeoutEnabled, afkTimeoutSeconds, afkWarnSeconds, maxAutoMoves: afk.maxAutoMoves, rulesVersion: RULES_VERSION };
    socket.emit('game:started', { ...base, playerId: player.id, mark: 'X' });
    opponentSocket?.emit('game:started', { ...base, playerId: p2.id, mark: 'O' });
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
    const gd = r?.gameData as TicTacToeGameData | undefined;
    if (r && gd && (gd.maxAutoMoves ?? 0) > 0 && (gd.autoMoves?.[loserId] ?? 0) < (gd.maxAutoMoves ?? 0)) {
      const cell = autoCell(gd.board, r.moveHistory.length);
      if (cell !== null && makeMove(roomId, loserId, cell, { auto: true }).ok) return;
    }
    const winner = r?.players.find(p => p.id !== loserId);
    emitGameOver(roomId, winner?.id, 'afk_timeout');
  };

  /**
   * Play one move for `playerId`: everything the `game:move` handler does after its socket checks, so the AFK timer's automatic move goes
   * through exactly the same path. Error strings are the ones this server has always sent.
   */
  const makeMove = (roomId: string, playerId: string, position: number, opts: { auto?: boolean } = {}): { ok: true } | { ok: false; error: string } => {
    const room = gameStateManager.getRoom(roomId);
    if (!room) return { ok: false, error: 'Room not found' };
    if (room.state !== 'playing') return { ok: false, error: 'Game is not in progress' };
    const player = room.players[room.currentTurn];
    if (player.id !== playerId) return { ok: false, error: 'Not your turn' };

    const gameData = room.gameData as TicTacToeGameData;
    const result = playMove(gameData.board, gameData.currentPlayer, position);
    if (!result) return { ok: false, error: 'Invalid move' };

    // Everything set on the data BEFORE the save: updateGameState copies what it is given.
    const autoMoves = { ...(gameData.autoMoves ?? {}), [playerId]: opts.auto ? (gameData.autoMoves?.[playerId] ?? 0) + 1 : 0 };
    const newGameData: TicTacToeGameData = { ...gameData, board: result.board, currentPlayer: result.currentPlayer, winner: result.winner, winningLine: result.winningLine, isDraw: result.isDraw, autoMoves };
    gameStateManager.updateGameState(roomId, newGameData, { position, mark: gameData.playerMarks[playerId], playerId });
    gameStateManager.switchTurn(roomId);

    const updated = gameStateManager.getRoom(roomId);
    ns.to(roomId).emit('game:move:made', { position, mark: gameData.playerMarks[playerId], board: newGameData.board, currentTurn: updated?.currentTurn ?? room.currentTurn, moveHistory: updated?.moveHistory ?? room.moveHistory, ...(opts.auto ? { auto: true } : {}) });
    ns.to(roomId).emit('tictactoe:afk_warning_cleared');

    if (result.winner || result.isDraw) {
      const winner = result.winner ? Object.keys(gameData.playerMarks).find(pid => gameData.playerMarks[pid] === result.winner) : undefined;
      emitGameOver(roomId, winner, result.winner ? 'victory' : 'draw', { winningLine: result.winningLine });
      return { ok: true };
    }

    startAfkTimer(roomId, ns, 'tictactoe:afk_warning', onAfkForfeit, afkCfg(newGameData));
    return { ok: true };
  };

  // ── Matchmaker ───────────────────────────────────────────────────────────
  const matchmaker = new GroupMatchmaker(
    (_game: string, groups: MatchGroup[], _config, info) => {
      const [g1, g2] = groups;
      if (!g1 || !g2) return;
      const p1 = g1.players[0];
      const p2 = g2.players[0];
      if (!p1 || !p2) return;

      const p1Socket = p1.socketId ? (ns.sockets.get(p1.socketId) ?? null) : null;
      const p2Socket = p2.socketId ? (ns.sockets.get(p2.socketId) ?? null) : null;

      if (!p1Socket) return;

      const player1: Player = { id: p1.playerId, socketId: p1.socketId, username: p1.username, elo: DEFAULT_ELO, groupId: g1.id };
      const player2: Player = { id: p2.playerId, socketId: p2.socketId, username: p2.username, elo: DEFAULT_ELO, groupId: g2.id };

      const sessionId = p1.sessionId ?? p2.sessionId;
      startRoom(p1Socket, player1, player2, p2Socket, sessionId, true, DEFAULT_AFK_TIMEOUT_SEC, DEFAULT_AFK_WARN_SEC, groups, info);
    },
    ns,
  );

  /**
   * 🌐 REST → live-process bridge for the full hosted lifecycle —
   * mirrors checkers' own copy exactly (that file, GAME='checkers',
   * is the reference implementation this was built against). Subscribed
   * ONCE here, at module-load time, not per-connection.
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
    console.log(`[tictactoe] connect ${socket.id}`);
    socket.onAny((event, ...args) => console.log(`[tictactoe] ${socket.id} >> ${event}`, JSON.stringify(args)));

    /**
     * 🔌 Registers this connection the instant it authenticates, and
     * writes connect/disconnect history onto the session record — same
     * registry, same reasoning, same fire-and-forget dynamic-import
     * pattern as checkers' own copy (the reference implementation this
     * was mirrored from directly, not reinvented).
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
      const elo = data.elo || DEFAULT_ELO;
      const afkTimeoutEnabled = data.afkTimeoutEnabled !== false;
      const afkTimeoutSeconds = data.afkTimeoutSeconds ?? DEFAULT_AFK_TIMEOUT_SEC;
      const afkWarnSeconds = data.afkWarnSeconds ?? DEFAULT_AFK_WARN_SEC;

      const player: Player = { id: playerId, socketId: socket.id, username: data.username, elo };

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
      elo?: number; afkTimeoutEnabled?: boolean; afkTimeoutSeconds?: number; afkWarnSeconds?: number;
    }) => {
      if (!requireOwnPlayerId(socket, data.playerId)) return;
      const playerId = data.playerId;
      const elo = data.elo || DEFAULT_ELO;
      const afkTimeoutEnabled = data.afkTimeoutEnabled !== false;
      const afkTimeoutSeconds = data.afkTimeoutSeconds ?? DEFAULT_AFK_TIMEOUT_SEC;
      const afkWarnSeconds = data.afkWarnSeconds ?? DEFAULT_AFK_WARN_SEC;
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
        playerId: player.id,
        socketId: socket.id,
        username: data.username,
        rating: 1,
        sessionId: data.sessionId,
      }, getMatchConfig(GAME), data.groupId);
    });

    // ── Hosted flow ────────────────────────────────────────────────────────
    /**
     * 🏢 hosted:submit_group / hosted:start_match — the SOCKET way to build a hosted match, for tenants that have no
     * live backend of their own (the REST routes under /v1/matchmaking/hosted/* need an API key held by a server).
     *
     * ⚠️ USE AT YOUR OWN RISK. Supported, not deprecated, but these two events trust the client. Checked by running
     * them against this game (a third player with their own valid token, naming two other players):
     *   - The ids in `playerIds` are NOT compared with the caller. Any connected player can name any other connected
     *     player, so a player can put others into a match they did not ask for, even players who are idle.
     *   - The only test is "is this id connected". It is NOT asked whether the player is already in a `playing`
     *     room, so a player can end up in two rooms at once (the first room keeps running).
     *   - A player who dropped and reconnected can be named before they send `game:reconnect`, which starts a new
     *     room instead of returning them to their old one. While their socket is down they are safe.
     * With a live backend, prefer the REST routes: the API key proves who is asking. The same "not already busy" gap
     * exists there too, so a tenant backend must not submit a player who is in a match.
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

    socket.on('game:move', async (data: { roomId: string; position: number; playerId: string }) => {
      const room = gameStateManager.getRoom(data.roomId);
      if (!room) { socket.emit('error', { message: 'Room not found' }); return; }
      if (room.state !== 'playing') { socket.emit('error', { message: 'Game is not in progress' }); return; }
      const player = room.players[room.currentTurn];
      if (!ownsSeat(socket, room, data.playerId)) { socket.emit('error', { message: 'Not your seat' }); return; }
      if (player.id !== data.playerId) { socket.emit('error', { message: 'Not your turn' }); return; }

      const played = makeMove(data.roomId, data.playerId, data.position);
      if (!played.ok) socket.emit('error', { message: played.error });
    });

    registerBaseHandlers(socket, ns, GAME, emitGameOver, (_s, room) => {
      const gd = room.gameData as TicTacToeGameData;
      const pid = room.players.find((p: Player) => p.socketId === _s.id)?.id;
      return { mark: gd.playerMarks[pid ?? ''] ?? 'X', rulesVersion: RULES_VERSION };
    }, (socketId) => {
      matchmaker.leaveQueueBySocketId(GAME, socketId);
    });
  });
};