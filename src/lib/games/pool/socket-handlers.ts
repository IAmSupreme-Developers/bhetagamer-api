import { Server as SocketIOServer, Socket } from 'socket.io';
import { v4 as uuidv4 } from 'uuid';
import { isAuthorizedPlayer, attachSessionAuth, requireSession, requireOwnPlayerId } from '@/lib/socket/session-auth';
import { gameStateManager, registerDisconnectForfeitHook, Player , BaseGameData } from '@/lib/game-engine-multi/GameStateManager';
import { GroupMatchmaker } from '@/lib/game-engine-multi/GroupMatchmakerV2';
import { buildMatchPayload, groupsFromPlayers } from '../shared/multi/group-utils';
import { publicPlayers } from '../shared/multi/seat-guards';
import { replyReconnectFailed } from '../shared/multi/reconnect';
import { createGameRoom } from '../shared/multi/room-factory';
import { getMatchConfig } from '../shared/game-configs';
import { RULES_VERSION, DEFAULT_CONFIG } from '@beta-gamer/pool';
import { isBlackBallPocketed } from './gameDataUtils';
import { playShot, autoShotFor, mayAutoShoot, initialGameData } from './play';
import type { PlayResult } from './play';
import { matchRecordOf, endingAction } from './record';
import { resolveRoomPoolConfig } from './config';
import type { PoolGameData } from './types';
import type { MatchGroup, MatchPlayer, MatchStartInfo } from '@/lib/gaas/types';
import { safeMarkSessionEnded } from '../shared/lifecycle';
import { registerWebhookRecord } from '../shared/session';
import { registerAbortHook } from '../shared/abort';
import socketEventbus from '@/lib/socket/eventbus';
import type { HostedSubmitGroupPayload, HostedStartMatchPayload, HostedGetPoolPayload, HostedCreateTicketPayload, HostedAddPlayerPayload, HostedPromoteTicketPayload } from '@/lib/socket/eventbus';

export type { PoolOutcome } from './types';

const GAME = 'pool' as const;

// ─── Main handler ─────────────────────────────────────────────────────────────

export const initializePoolHandlers = (io: SocketIOServer) => {
  const ns = io.of('/pool');
  attachSessionAuth(ns); // reject handshake before any pool:* event can fire

  // Per-room AFK timers
  const shotTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
  const shotWarnTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
  const warnedRooms = new Set<string>(); // only emit *_cleared when a warning was actually shown

  // ── Timer management ───────────────────────────────────────────────────────

  function clearTimers(roomId: string) {
    const s = shotTimers.get(roomId); if (s) { clearTimeout(s); shotTimers.delete(roomId); }
    const w = shotWarnTimers.get(roomId); if (w) { clearTimeout(w); shotWarnTimers.delete(roomId); }
    if (warnedRooms.delete(roomId)) ns.to(roomId).emit('pool:afk_warning_cleared');
  }

  function forfeit(roomId: string, losingPlayerId: string, reason: string) {
    const room = gameStateManager.getRoom(roomId);
    if (!room || room.state !== 'playing') return;
    console.log(`[pool:forfeit] roomId=${roomId} loser=${losingPlayerId} reason=${reason}`);
    clearTimers(roomId);
    // The record says how the match ended: log it BEFORE saving (updateGameState copies what it is given).
    if (reason === 'afk_timeout') {
      const gd = room.gameData as PoolGameData;
      gameStateManager.updateGameState(roomId, { actions: [...(gd.actions ?? []), endingAction(gd, losingPlayerId, 'afk')] });
    }
    const winner = room.players.find(p => p.id !== losingPlayerId);
    gameStateManager.endGame(roomId, winner?.id);
    ns.to(roomId).emit('game:over', { winner: winner?.id, reason });
    // Report the result to the tenant (katika) so it can settle any stake.
    safeMarkSessionEnded(roomId, GAME, winner?.id, reason);
  }

  // A player who disconnects gets 60s to come back (the room is paused
  // meanwhile). If they don't, GameStateManager ends the game and reports the
  // result to the tenant itself — this only tells the winner's client.
  registerDisconnectForfeitHook(GAME, (roomId, winner) => {
    clearTimers(roomId);
    ns.to(roomId).emit('game:over', { winner, reason: 'disconnect' });
  });

  // The tenant stopped this match (POST /v1/rooms/:roomId/abort). No winner. The timers are cleared first, so nothing fires after the
  // stop; the players are told with `game:over` (`reason: 'cancelled'`, the tenant's text as `abortReason`); the tenant's `game.ended`
  // webhook carries the same text in result.finalState.
  registerAbortHook(GAME, (roomId, { reason }) => {
    clearTimers(roomId);
    gameStateManager.endGame(roomId, undefined);
    ns.to(roomId).emit('game:over', { winner: undefined, reason: 'cancelled', abortReason: reason });
    safeMarkSessionEnded(roomId, GAME, undefined, 'cancelled', { abortReason: reason, abortedBy: 'tenant' });
  });

  // What the tenant keeps of the match: every action, the setup, the final board and a summary of each shot (see record.ts).
  registerWebhookRecord(GAME, (room) => matchRecordOf(room.gameData as unknown as PoolGameData));

  // Starts the shot countdown for the player to shoot: warns at the match's warning time, then at its timeout plays an automatic shot
  // (while the player has automatic shots left, see config.maxAutoShots) or forfeits. Both times come from the match's own config.
  function startShotTimer(roomId: string, playerIdToPlay: string) {
    clearTimers(roomId);
    const cfg = (gameStateManager.getRoom(roomId)?.gameData as PoolGameData | undefined)?.config ?? DEFAULT_CONFIG;
    shotWarnTimers.set(roomId, setTimeout(() => {
      const room = gameStateManager.getRoom(roomId);
      if (!room || room.state !== 'playing') return;
      const left = cfg.afkTimeoutMs - cfg.afkWarnMs;
      warnedRooms.add(roomId);
      ns.to(roomId).emit('pool:afk_warning', { playerId: playerIdToPlay, secondsRemaining: Math.round(left / 1000), expiresAt: Date.now() + left });
    }, cfg.afkWarnMs));
    shotTimers.set(roomId, setTimeout(() => onShotTimeout(roomId, playerIdToPlay), cfg.afkTimeoutMs));
  }

  function onShotTimeout(roomId: string, playerId: string) {
    const room = gameStateManager.getRoom(roomId);
    if (!room || room.state !== 'playing') return;
    const gd = room.gameData as PoolGameData;
    if (gd.gameOver || gd.playerIds[gd.turn] !== playerId) return; // not this player's shot any more
    if (mayAutoShoot(gd, playerId)) {
      const played = playShot(gd, playerId, autoShotFor(gd), { auto: true });
      if (played.ok) { commitShot(roomId, played, playerId, true); return; }
    }
    forfeit(roomId, playerId, 'afk_timeout');
  }

  // ── Apply a played shot and advance the game ────────────────────────────────
  // The shot was simulated by @beta-gamer/pool (play.ts): save the room's new data, tell everyone ONCE (the trajectory to replay and
  // what it meant), then end the game or start the next player's countdown. `auto` marks a shot played for an AFK player.

  function commitShot(roomId: string, played: Extract<PlayResult, { ok: true }>, fromPlayerId: string, auto = false) {
    const room = gameStateManager.getRoom(roomId);
    if (!room || room.state !== 'playing') return;
    clearTimers(roomId);

    const { gameData: newGameData, outcome, trajectory, shot } = played;
    gameStateManager.updateGameState(roomId, newGameData);

    // One authoritative message: the recording plus what it means. `shot` is the shot as it was played (power cut to the maximum) so a
    // client that already started the shot on its own screen can compare; `rulesVersion` tells it which rules the server ran.
    ns.to(roomId).emit('pool:shot:resolved', { trajectory, outcome, fromPlayerId, shot, rulesVersion: RULES_VERSION, ...(auto ? { auto: true } : {}) });

    if (newGameData.gameOver) {
      const detail = (() => {
        if (outcome.foul && outcome.gameWon) return 'black ball potted on foul — opponent wins';
        if (isBlackBallPocketed(newGameData.ballPositions) && !outcome.foul) return 'black ball potted legally';
        if (outcome.gameWon && !outcome.foul) return 'black ball potted';
        return 'game over';
      })();
      console.log(`[pool:game:over] winner=${newGameData.winner} detail="${detail}" roomId=${roomId}`);
      gameStateManager.endGame(roomId, newGameData.winner ?? undefined);
      ns.to(roomId).emit('game:over', { winner: newGameData.winner, reason: 'victory', detail });
      safeMarkSessionEnded(roomId, GAME, newGameData.winner ?? undefined, 'victory');
      return;
    }

    startShotTimer(roomId, newGameData.playerIds[newGameData.turn]);
  }

  // ── Match maker ─────────────────────────────────────────────────────────────

  const matchmaker = new GroupMatchmaker(
    (_game: string, matchGroups: MatchGroup[], _config: any, info?: MatchStartInfo) => {
      const { players, sockets } = buildMatchPayload(matchGroups, ns);
      const [player1, player2] = players;
      const [p1Socket, p2Socket] = sockets;
      if (!player1 || !player2 || !p1Socket || !p2Socket) return;

      // The AFK limits of THIS match: the tenant's gameRules / afkConfig, bounded, else the numbers pool has always used.
      const config = resolveRoomPoolConfig([p1Socket, p2Socket]);
      const startData = initialGameData([player1.id, player2.id], config);
      const { ballPositions } = startData;
      // 🐛 sessionId was never passed here before — pool rooms had no way
      // to resolve back to a GaaS session at all, so game.ended (and now
      // match.started) could never dispatch for pool. Same derivation
      // every other game's onMatchFound already uses.
      const sessionId = matchGroups[0]?.players[0]?.sessionId ?? matchGroups[1]?.players[0]?.sessionId;
      const { room } = createGameRoom({
        game: GAME,
        players: [player1, player2],
        sockets: [p1Socket, p2Socket],
        groups: groupsFromPlayers([player1, player2]),
        namespace: ns,
        sessionId,
        initialGameData: startData,
        matchGroups,
        matchInfo: info,
      });
      // `rulesVersion`, `config` and `afkTimeoutSeconds` are additions: apps that do not read them are not affected.
      const base = { roomId: room.id, players: publicPlayers(room.players), ballPositions, rulesVersion: RULES_VERSION, config, afkTimeoutSeconds: Math.round(config.afkTimeoutMs / 1000) };
      p1Socket.emit('game:started', { ...base, playerId: player1.id, playerIndex: 0 });
      p2Socket.emit('game:started', { ...base, playerId: player2.id, playerIndex: 1 });
      startShotTimer(room.id, player1.id);
    },
    ns,
  );

  /**
   * 🌐 REST → live-process bridge for the full hosted lifecycle —
   * mirrors checkers'/tictactoe's/connect4's own copy exactly.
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

  // ── Connection ─────────────────────────────────────────────────────────────

  ns.on('connection', (socket: Socket) => {
    socket.onAny((event, ...args) => {
      console.log(`[pool] [${socket.id}] ${event}`, args.length ? args : '');
    });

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

    // ── matchmaking:join ───────────────────────────────────────────────────
    // Entry point for all players. Handles reconnect, bot game, and PvP queue.

    socket.on('matchmaking:join', async (data: {
      username:       string;
      playerId?:      string;
      elo?:           number;
      sessionId?:     string;
    }) => {
      if (data.playerId && !requireOwnPlayerId(socket, data.playerId)) return;
      const playerId = data.playerId || uuidv4();
      const elo      = data.elo || 1200;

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

      // Reconnect: player already has an active room
      const existingRoom = gameStateManager.getRoomByPlayerId(playerId);
      if (existingRoom && existingRoom.state === 'playing') {
        const ok = gameStateManager.handleReconnect(playerId, socket.id);
        if (ok) {
          socket.join(existingRoom.id);
          const gd          = existingRoom.gameData as PoolGameData;
          const playerIndex = gd.playerIds.indexOf(playerId) as 0 | 1;
          socket.emit('game:reconnected', { roomId: existingRoom.id, playerId, playerIndex, players: existingRoom.players, gameData: gd, rulesVersion: RULES_VERSION });
          ns.to(existingRoom.id).emit('player:reconnected', { playerId });
          return;
        }
      }

      // PvP queue — use GroupMatchmaker
      const player: MatchPlayer = {
        playerId,
        socketId: socket.id,
        username: data.username,
        rating: 1,
        sessionId: data.sessionId,
      };
      matchmaker.joinQueue(GAME, tenantId, player, getMatchConfig(GAME));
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
      elo?: number;
    }) => {
      if (!requireOwnPlayerId(socket, data.playerId)) return;
      const playerId = data.playerId;
      let tenantId = '__no_session__';
      if (data.sessionId) {
        try {
          const { getSessionById } = await import('../../gaas/service');
          const session = await getSessionById(data.sessionId, GAME);
          if (session?.tenantId) tenantId = session.tenantId;
        } catch { }
      }
      const player: MatchPlayer = {
        playerId,
        socketId: socket.id,
        username: data.username,
        rating: data.elo || 1,
        sessionId: data.sessionId,
      };
      matchmaker.joinQueue(GAME, tenantId, player, getMatchConfig(GAME), data.groupId);
    });

    // ── pool:shot ─────────────────────────────────────────
    // Server now runs the shot itself — no client-reported outcome, no
    // outcome timer, no "ask the opponent instead" fallback. The result is
    // computed synchronously in this handler and broadcast once.

    socket.on('pool:shot', (data: { roomId: string; playerId: string; power: number; rotation: number; cueBallPos?: { x: number; y: number } }) => {
      const room = gameStateManager.getRoom(data.roomId);
      if (!room || room.state !== 'playing') { socket.emit('error', { message: 'Room not found or not in progress' }); return; }
      const gd = room.gameData as PoolGameData;
      if (data.playerId !== gd.playerIds[gd.turn]) { socket.emit('error', { message: 'Not your turn' }); return; }
      if (!isAuthorizedPlayer(socket, data.playerId)) { socket.emit('error', { message: 'playerId not recognized for this session' }); return; }

      // 🛡️ power/rotation come straight off the wire. play.ts rejects NaN/Infinity and power <= 0, cuts power to the maximum
      // (an enormous power would let the cue ball pass through other balls, which are only tested at each tick's end point), and
      // accepts a cue ball spot ONLY when the server's own state says this player has ball in hand AND the spot passes the table
      // check (not on a ball, in a pocket or past the rails). Outside that window a cueBallPos in the payload is ignored.
      const played = playShot(gd, data.playerId, { power: data.power, rotation: data.rotation, cueBallPos: data.cueBallPos });
      if (!played.ok) { socket.emit('error', { message: played.error }); return; }

      commitShot(data.roomId, played, data.playerId);
    });


    // ── game:reconnect ─────────────────────────────────────────────────────
    // Pool has its own copy of this handler (not the shared socket-base
    // files patched earlier), so it needed the same gate applied directly:
    // handleReconnect() rebinds a seat's socketId to whoever calls this —
    // unguarded, that's a seat hijack, not just a reconnect.

    socket.on('game:reconnect', (data: { playerId: string }) => {
      if (!isAuthorizedPlayer(socket, data.playerId)) {
        socket.emit('error', { message: 'playerId not recognized for this session' });
        return;
      }
      const ok = gameStateManager.handleReconnect(data.playerId, socket.id);
      if (!ok) { replyReconnectFailed(socket); return; }
      const room = gameStateManager.getRoomByPlayerId(data.playerId);
      if (!room) { replyReconnectFailed(socket); return; }
      socket.join(room.id);
      const gd          = room.gameData as PoolGameData;
      const playerIndex = gd.playerIds.indexOf(data.playerId) as 0 | 1;
      socket.emit('game:reconnected', { roomId: room.id, playerId: data.playerId, playerIndex, players: publicPlayers(room.players), gameData: gd, rulesVersion: RULES_VERSION });
      ns.to(room.id).emit('player:reconnected', { playerId: data.playerId });
    });

    // ── game:resign ────────────────────────────────────────────────────────

    socket.on('game:resign', (data: { roomId: string; playerId: string }) => {
      const room = gameStateManager.getRoom(data.roomId);
      if (!room) return;
      const resigner = room.players.find(p => p.id === data.playerId);
      if (!resigner || resigner.socketId !== socket.id) {
        socket.emit('error', { message: 'Not your seat' });
        return;
      }
      // A match that is already over cannot be resigned (it would be reported a second time).
      if (room.state !== 'playing') { socket.emit('error', { message: 'Game is not in progress' }); return; }
      clearTimers(data.roomId);
      const gd = room.gameData as PoolGameData;
      gameStateManager.updateGameState(data.roomId, { actions: [...(gd.actions ?? []), endingAction(gd, data.playerId, 'resign')] });
      const winner = room.players.find(p => p.id !== data.playerId);
      gameStateManager.endGame(data.roomId, winner?.id);
      ns.to(data.roomId).emit('game:over', { winner: winner?.id, reason: 'resignation' });
      safeMarkSessionEnded(data.roomId, GAME, winner?.id, 'resignation');
    });

    // ── disconnect ─────────────────────────────────────────────────────────
    // Give player 60s to reconnect before removing from room.

    socket.on('disconnect', () => {
      const room = gameStateManager.getRoomBySocketId(socket.id);
      if (room) {
        ns.to(room.id).emit('player:disconnected', { playerId: room.players.find(p => p.socketId === socket.id)?.id });
        gameStateManager.handleDisconnect(socket.id, 60_000);
      } else {
        matchmaker.leaveQueueBySocketId(GAME, socket.id);
      }
    });
  });
};