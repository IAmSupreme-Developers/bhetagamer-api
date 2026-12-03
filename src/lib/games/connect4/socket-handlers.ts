import { Server as SocketIOServer, Socket, Namespace } from 'socket.io';
import { attachSessionAuth, requireSession, requireOwnPlayerId } from '@/lib/socket/session-auth';
import { v4 as uuidv4 } from 'uuid';
import { gameStateManager, registerDisconnectForfeitHook, Player , BaseGameData } from '@/lib/game-engine-multi/GameStateManager';
import { GroupMatchmaker } from '@/lib/game-engine-multi/GroupMatchmakerV2';
import { buildMatchPayload, groupsFromPlayers } from '../shared/multi/group-utils';
import { createGameRoom } from '../shared/multi/room-factory';
import { getMatchConfig } from '../shared/game-configs';
import { safeMarkSessionEnded } from '../shared/lifecycle';
import type { MatchGroup } from '@/lib/gaas/types';
import { Connect4Engine, Board, Player as C4Player } from '../../game-engine-multi/Engines/Connect4Engine';
import { startAfkTimer, clearAfkTimer, AfkConfig } from '../shared/multi/afk-timers';
import { registerBaseHandlers, ownsSeat } from '../shared/multi/socket-base';
import { publicPlayers } from '../shared/multi/seat-guards';
import socketEventbus from '@/lib/socket/eventbus';
import type { HostedSubmitGroupPayload, HostedStartMatchPayload, HostedGetPoolPayload, HostedCreateTicketPayload, HostedAddPlayerPayload, HostedPromoteTicketPayload } from '@/lib/socket/eventbus';

const GAME = 'connect4' as const;
const DEFAULT_ELO = 1200;
const DEFAULT_AFK_TIMEOUT_SEC = 90;
const DEFAULT_AFK_WARN_SEC = 30;

interface Connect4GameData extends BaseGameData {
  engine: Connect4Engine;
  board: Board;
  currentPlayer: C4Player;
  playerColors: { [playerId: string]: C4Player };
  winner: C4Player | null;
  winningCells: number[] | null;
  isDraw: boolean;
  lastMove: number | null;
  afkTimeoutEnabled: boolean;
  afkTimeoutSeconds: number;
  afkWarnSeconds: number;
  sessionId?: string;
}

export const initializeConnect4Handlers = (io: SocketIOServer) => {
  const ns = io.of('/connect4');
  attachSessionAuth(ns); // reject handshake before any game:* event can fire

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

  const onAfkForfeit = (roomId: string, loserId: string) => {
    const r = gameStateManager.getRoom(roomId);
    const winner = r?.players.find(p => p.id !== loserId);
    emitGameOver(roomId, winner?.id, 'afk_timeout');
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
  ) => {
    const [player, p2] = players;
    const engine = new Connect4Engine();

    const initialGameData: Connect4GameData = {
      engine,
      board: engine.getBoard(),
      currentPlayer: 'red',
      playerColors: { [player.id]: 'red', [p2.id]: 'yellow' },
      winner: null,
      winningCells: null,
      isDraw: false,
      lastMove: null,
      afkTimeoutEnabled,
      afkTimeoutSeconds,
      afkWarnSeconds,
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
    });

    // Game-specific game:started emit
    const base = {
      roomId: room.id,
      players: publicPlayers(room.players),
      board: initialGameData.board,
      currentTurn: room.currentTurn,
      rows: engine.getRows(),
      cols: engine.getCols(),
      afkTimeoutEnabled,
      afkTimeoutSeconds,
      afkWarnSeconds,
    };
    sockets[0]?.emit('game:started', { ...base, playerId: player.id, color: 'red' });
    sockets[1]?.emit('game:started', { ...base, playerId: p2.id, color: 'yellow' });
  };

  // ── Matchmaker ───────────────────────────────────────────────────────────
  const matchmaker = new GroupMatchmaker(
    (_game: string, matchGroups: MatchGroup[], _config: any) => {
      const { players, sockets, groups } = buildMatchPayload(matchGroups, ns);
      const sessionId = matchGroups[0]?.players[0]?.sessionId ?? matchGroups[1]?.players[0]?.sessionId;
      startRoom(players, sockets, sessionId, true, DEFAULT_AFK_TIMEOUT_SEC, DEFAULT_AFK_WARN_SEC, groups, matchGroups);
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
    socket.onAny((event, ...args) => console.log(`[${GAME}] ${socket.id} >> ${event}`, args.length ? args : ''));

    /**
     * 🔌 Registers this connection the instant it authenticates, and
     * writes connect/disconnect history onto the session record — same
     * registry, same fire-and-forget dynamic-import pattern as every
     * other migrated game.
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
      const afkTimeoutEnabled = data.afkTimeoutEnabled !== false;
      const afkTimeoutSeconds = data.afkTimeoutSeconds ?? DEFAULT_AFK_TIMEOUT_SEC;
      const afkWarnSeconds = data.afkWarnSeconds ?? DEFAULT_AFK_WARN_SEC;
      const player: Player = { id: playerId, socketId: socket.id, username: data.username, elo: data.elo ?? DEFAULT_ELO };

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

      const gameData = room.gameData as Connect4GameData;
      const engine = new Connect4Engine();
      engine.loadState(gameData.board, gameData.currentPlayer);
      const position = engine.dropPiece(data.column);
      if (position === -1) { socket.emit('error', { message: 'Invalid move - column full or invalid' }); return; }

      const result = engine.checkWinner();
      const newGameData: Connect4GameData = { ...gameData, engine, board: engine.getBoard(), currentPlayer: engine.getCurrentPlayer(), winner: result.winner, winningCells: result.winningCells, isDraw: result.isDraw, lastMove: position };
      gameStateManager.updateGameState(data.roomId, newGameData, { column: data.column, position, playerId: data.playerId });
      gameStateManager.switchTurn(data.roomId);

      ns.to(data.roomId).emit('game:move:made', { column: data.column, position, board: newGameData.board, currentTurn: room.currentTurn, moveHistory: room.moveHistory, lastMove: position });
      ns.to(data.roomId).emit('connect4:afk_warning_cleared');

      if (result.winner || result.isDraw) {
        const winner = result.winner ? Object.keys(gameData.playerColors).find(pid => gameData.playerColors[pid] === result.winner) : undefined;
        emitGameOver(data.roomId, winner, result.winner ? 'Four in a row!' : 'Board full - Draw', { winningCells: result.winningCells });
        return;
      }

      startAfkTimer(data.roomId, ns, 'connect4:afk_warning', onAfkForfeit, afkCfg(newGameData));
    });

    /**
     * 🏢 hosted:submit_group / hosted:start_match — mirrored directly
     * from checkers'/tictactoe's own inline copy. connect4's "hosted"
     * flow below (hosted:create) is the same older roomCode-sharing
     * mechanism — a different, pre-existing pattern, unrelated to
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
      // Don't call methods on gd.engine directly — after a Redis
      // rehydrate, gd.engine is a plain object (JSON.stringify strips
      // class prototypes), so gd.engine.getRows/getCols would throw.
      // game:move already never trusts the stored engine's methods either
      // (it always does `new Connect4Engine(); engine.loadState(...)`) —
      // mirroring that same defensive pattern here. Board dimensions are
      // fixed constants (never customized per-room), so a fresh instance
      // is exactly as correct as reading from a live one would've been.
      const engine = new Connect4Engine();
      return { color: gd.playerColors[pid ?? ''], rows: engine.getRows(), cols: engine.getCols() };
    }, (socketId) => {
      matchmaker.leaveQueueBySocketId(GAME, socketId);
    });
  });
};