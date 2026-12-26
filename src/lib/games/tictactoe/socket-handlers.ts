import { Server as SocketIOServer, Socket, Namespace } from 'socket.io';
import { attachSessionAuth, requireSession, requireOwnPlayerId } from '@/lib/socket/session-auth';
import { v4 as uuidv4 } from 'uuid';
import { gameStateManager, registerDisconnectForfeitHook, Player , BaseGameData } from '@/lib/game-engine-multi/GameStateManager';
import { GroupMatchmaker } from '@/lib/game-engine-multi/GroupMatchmakerV2';
import { buildMatchPayload, groupsFromPlayers } from '../shared/multi/group-utils';
import { createGameRoom } from '../shared/multi/room-factory';
import { getMatchConfig } from '../shared/game-configs';
import type { MatchGroup } from '@/lib/gaas/types';
import { initialState, buildMatchRecord, RULES_VERSION } from '@beta-gamer/tictactoe';
import type { Cell, Mark } from '@beta-gamer/tictactoe';
import { playMove } from './move';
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

function generateRoomCode(): string {
  return Math.random().toString(36).substring(2, 8).toUpperCase();
}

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
  sessionId?: string;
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
  ) => {
    const start = initialState();
    const initialGameData: TicTacToeGameData = {
      board: start.board, currentPlayer: start.turn,
      playerMarks: { [player.id]: 'X', [p2.id]: 'O' },
      winner: null, winningLine: null, isDraw: false,
      afkTimeoutEnabled, afkTimeoutSeconds, afkWarnSeconds, sessionId,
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
    });

    const base = { roomId: room.id, players: publicPlayers(room.players), board: initialGameData.board, currentTurn: room.currentTurn, afkTimeoutEnabled, afkTimeoutSeconds, afkWarnSeconds, rulesVersion: RULES_VERSION };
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

  const onAfkForfeit = (roomId: string, loserId: string) => {
    const r = gameStateManager.getRoom(roomId);
    const winner = r?.players.find(p => p.id !== loserId);
    emitGameOver(roomId, winner?.id, 'afk_timeout');
  };

  // ── Matchmaker ───────────────────────────────────────────────────────────
  const matchmaker = new GroupMatchmaker(
    (_game: string, groups: MatchGroup[]) => {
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
      startRoom(p1Socket, player1, player2, p2Socket, sessionId, true, DEFAULT_AFK_TIMEOUT_SEC, DEFAULT_AFK_WARN_SEC, groups);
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
      // matchmaking:join — see GroupMatchmaker.ts's partitionKey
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
    socket.on('hosted:create', async (data: {
      username: string; playerId?: string; elo?: number;
      afkTimeoutEnabled?: boolean; sessionId?: string;
    }) => {
      if (data.playerId && !requireOwnPlayerId(socket, data.playerId)) return;
      const playerId = data.playerId || uuidv4();
      const player: Player = { id: playerId, socketId: socket.id, username: data.username, elo: data.elo ?? DEFAULT_ELO };
      const afkTimeoutEnabled = data.afkTimeoutEnabled !== false;

      // Read roomCode from session to keep consistent with session token
      let roomCode = generateRoomCode();
      if (data.sessionId) {
        try {
          const { getSessionById } = await import('../../gaas/service');
          const session = await getSessionById(data.sessionId, GAME);
          if (session?.roomCode) roomCode = session.roomCode;
        } catch {}
      }

      const room = gameStateManager.createPrivateRoom(GAME, player, roomCode);
      socket.join(room.id);
      socket.emit('private:created', { roomId: room.id, roomCode, playerId: player.id });

      if (data.sessionId) {
        gameStateManager.updateGameState(room.id, { sessionId: data.sessionId });
      }
    });

    socket.on('private:join', async (data: {
      username: string; playerId?: string; elo?: number; roomCode: string;
      afkTimeoutEnabled?: boolean; sessionId?: string;
    }) => {
      const room = gameStateManager.getRoomByCode(data.roomCode);
      console.log(`[ttt:private:join] roomCode=${data.roomCode} found=${!!room} state=${room?.state} players=${room?.players.length}`);
      if (!room) { socket.emit('error', { message: 'Room not found', code: 'ROOM_NOT_FOUND' }); return; }
      if (room.gameType !== GAME) { socket.emit('error', { message: 'Wrong game', code: 'WRONG_GAME' }); return; }
      if (room.state !== 'waiting') { socket.emit('error', { message: 'Room already started', code: 'ROOM_STARTED' }); return; }
      if (room.players.length >= 2) { socket.emit('error', { message: 'Room is full', code: 'ROOM_FULL' }); return; }

      if (data.playerId && !requireOwnPlayerId(socket, data.playerId)) return;
      const playerId = data.playerId || uuidv4();
      const player2: Player = { id: playerId, socketId: socket.id, username: data.username, elo: data.elo ?? DEFAULT_ELO };
      gameStateManager.addPlayerToRoom(room.id, player2);
      socket.join(room.id);

      ns.to(room.id).emit('private:player_joined', { playerId, username: data.username, playerCount: room.players.length });

      // Start game when room is full
      if (room.players.length === 2) {
        console.log(`[ttt:private:join] starting game host=${room.players[0].id} p2=${player2.id}`);
        const hostPlayer = room.players[0];
        const hostSocket = hostPlayer.socketId ? (ns.sockets.get(hostPlayer.socketId) ?? null) : null;

        const start = initialState();
        const gameData: TicTacToeGameData = {
          board: start.board, currentPlayer: start.turn,
          playerMarks: { [hostPlayer.id]: 'X', [player2.id]: 'O' },
          winner: null, winningLine: null, isDraw: false,
          afkTimeoutEnabled: data.afkTimeoutEnabled !== false, afkTimeoutSeconds: DEFAULT_AFK_TIMEOUT_SEC, afkWarnSeconds: DEFAULT_AFK_WARN_SEC,
          // setGameData REPLACES the room's data, so the sessionId hosted:create saved on it must be carried over here, or the
          // match is not tied to its session and no game.ended webhook is ever sent for it.
          sessionId: room.gameData?.sessionId ?? data.sessionId,
        };
        gameStateManager.setGameData(room.id, gameData);

        const base = { roomId: room.id, players: publicPlayers(room.players), board: gameData.board, currentTurn: room.currentTurn, afkTimeoutEnabled: data.afkTimeoutEnabled !== false, afkTimeoutSeconds: DEFAULT_AFK_TIMEOUT_SEC, afkWarnSeconds: DEFAULT_AFK_WARN_SEC, rulesVersion: RULES_VERSION };
        hostSocket?.emit('game:started', { ...base, playerId: hostPlayer.id, mark: 'X' });
        socket.emit('game:started', { ...base, playerId: player2.id, mark: 'O' });

        startAfkTimer(room.id, ns, 'tictactoe:afk_warning', onAfkForfeit, { timeoutMs: DEFAULT_AFK_TIMEOUT_SEC * 1000, warnMs: (DEFAULT_AFK_TIMEOUT_SEC - DEFAULT_AFK_WARN_SEC) * 1000 });
      }
    });

    /**
     * 🏢 hosted:submit_group / hosted:start_match — mirrored directly
     * from checkers' own inline copy. tictactoe's "hosted" flow above
     * (hosted:create) is the same older roomCode-sharing mechanism
     * checkers had — a different, pre-existing pattern, unrelated to
     * GroupMatchmaker's tenant-isolated hosted pool.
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
      matchmaker.startMatch(GAME, tenantId, groups, config);
      socket.emit('hosted:match_started', { groupCount: groups.length });
    });

    socket.on('game:move', async (data: { roomId: string; position: number; playerId: string }) => {
      const room = gameStateManager.getRoom(data.roomId);
      if (!room) { socket.emit('error', { message: 'Room not found' }); return; }
      if (room.state !== 'playing') { socket.emit('error', { message: 'Game is not in progress' }); return; }
      const player = room.players[room.currentTurn];
      if (!ownsSeat(socket, room, data.playerId)) { socket.emit('error', { message: 'Not your seat' }); return; }
      if (player.id !== data.playerId) { socket.emit('error', { message: 'Not your turn' }); return; }

      const gameData = room.gameData as TicTacToeGameData;
      const result = playMove(gameData.board, gameData.currentPlayer, data.position);
      if (!result) { socket.emit('error', { message: 'Invalid move' }); return; }

      const newGameData: TicTacToeGameData = { ...gameData, board: result.board, currentPlayer: result.currentPlayer, winner: result.winner, winningLine: result.winningLine, isDraw: result.isDraw };
      gameStateManager.updateGameState(data.roomId, newGameData, { position: data.position, mark: gameData.playerMarks[data.playerId], playerId: data.playerId });
      gameStateManager.switchTurn(data.roomId);

      const updated = gameStateManager.getRoom(data.roomId);
      ns.to(data.roomId).emit('game:move:made', { position: data.position, mark: gameData.playerMarks[data.playerId], board: newGameData.board, currentTurn: updated?.currentTurn ?? room.currentTurn, moveHistory: updated?.moveHistory ?? room.moveHistory });
      ns.to(data.roomId).emit('tictactoe:afk_warning_cleared');

      if (result.winner || result.isDraw) {
        const winner = result.winner ? Object.keys(gameData.playerMarks).find(pid => gameData.playerMarks[pid] === result.winner) : undefined;
        emitGameOver(data.roomId, winner, result.winner ? 'victory' : 'draw', { winningLine: result.winningLine });
        return;
      }

      startAfkTimer(data.roomId, ns, 'tictactoe:afk_warning', onAfkForfeit, afkCfg(newGameData));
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