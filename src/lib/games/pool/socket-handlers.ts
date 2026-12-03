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
import { BallState } from '@/app/games/pool/lib/GameWorld';
import type { BallColor } from '@/app/games/pool/lib/constants';
import type { TurnOutcome } from '@/app/games/pool/lib/rules';
import { isValidPlacement } from '@/app/games/pool/lib/physics';
import { HeadlessGameWorld, PoolTrajectoryFrame } from './HeadlessPool';
import { buildGameData, isBlackBallPocketed } from './gameDataUtils';
import type { PoolGameData, PoolOutcome } from './types';
import type { MatchGroup, MatchPlayer } from '@/lib/gaas/types';
import { safeMarkSessionEnded } from '../shared/lifecycle';
import socketEventbus from '@/lib/socket/eventbus';
import type { HostedSubmitGroupPayload, HostedStartMatchPayload, HostedGetPoolPayload, HostedCreateTicketPayload, HostedAddPlayerPayload, HostedPromoteTicketPayload } from '@/lib/socket/eventbus';

export type { PoolOutcome } from './types';

const GAME = 'pool' as const;

// ─── AFK timeouts ─────────────────────────────────────────────────────────────

const SHOT_TIMEOUT = 90_000; // ms — time to take a shot before forfeit
const SHOT_WARN_MS = 60_000; // ms — warn at 30s remaining (matches chess's own AFK_WARNING_MS/AFK_TIMEOUT_MS convention)
const MAX_SHOT_POWER = 75;   // matches Stick.ts / TwoZoneController MAX_POWER — see the pool:shot validation below

// ─── Initial ball layout ──────────────────────────────────────────────────────

const INITIAL_POSITIONS = [
  {x:1022,y:413},{x:1056,y:393},{x:1090,y:452},{x:1126,y:354},{x:1126,y:433},
  {x:1162,y:413},{x:1162,y:491},{x:1056,y:433},{x:1090,y:374},{x:1126,y:393},
  {x:1126,y:472},{x:1162,y:335},{x:1162,y:374},{x:1162,y:452},{x:1090,y:413},
  {x:413, y:413},
];
const INITIAL_COLORS = [
  'yellow','yellow','yellow','yellow','yellow','yellow','yellow',
  'red','red','red','red','red','red','red','black','white',
];

function makeInitialBallPositions(): BallState[] {
  return INITIAL_POSITIONS.map((p, i) => ({
    index: i, x: p.x, y: p.y, visible: true, inHole: false, color: INITIAL_COLORS[i],
  }));
}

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
    const winner = room.players.find(p => p.id !== losingPlayerId);
    gameStateManager.endGame(roomId, winner?.id);
    ns.to(roomId).emit('game:over', { winner: winner?.id, reason });
    // Report the result to the tenant (katika) so it can settle any stake.
    // Every other game does this on game over; pool never did, so no result
    // was ever reported for it.
    safeMarkSessionEnded(roomId, GAME, winner?.id, reason);
  }

  // A player who disconnects gets 60s to come back (the room is paused
  // meanwhile). If they don't, GameStateManager ends the game and reports the
  // result to the tenant itself — this only tells the winner's client.
  registerDisconnectForfeitHook(GAME, (roomId, winner) => {
    clearTimers(roomId);
    ns.to(roomId).emit('game:over', { winner, reason: 'disconnect' });
  });

  // Starts 90s countdown — player must shoot or forfeit. Warns at 30s remaining, same as every other game, instead of
  // forfeiting with no notice (the only game that did this before this fix).
  function startShotTimer(roomId: string, playerIdToPlay: string) {
    clearTimers(roomId);
    shotWarnTimers.set(roomId, setTimeout(() => {
      const room = gameStateManager.getRoom(roomId);
      if (!room || room.state !== 'playing') return;
      const remaining = Math.round((SHOT_TIMEOUT - SHOT_WARN_MS) / 1000);
      const expiresAt = Date.now() + (SHOT_TIMEOUT - SHOT_WARN_MS);
      warnedRooms.add(roomId);
      ns.to(roomId).emit('pool:afk_warning', { playerId: playerIdToPlay, secondsRemaining: remaining, expiresAt });
    }, SHOT_WARN_MS));
    shotTimers.set(roomId, setTimeout(() => {
      forfeit(roomId, playerIdToPlay, 'afk_timeout');
    }, SHOT_TIMEOUT));
  }

  // ── Resolve a server-simulated shot and advance the game ────────────────────
  // Replaces the old resolveOutcome() — that one trusted a client-reported
  // PoolOutcome; this one is fed straight from HeadlessGameWorld, which just
  // ran the shot itself. No client message, no timer, nothing to wait for.

  function resolveHeadlessOutcome(
    roomId:        string,
    world:         HeadlessGameWorld,
    engineOutcome: TurnOutcome,
    trajectory:    PoolTrajectoryFrame[],
    fromPlayerId:  string,
  ) {
    const room = gameStateManager.getRoom(roomId);
    if (!room || room.state !== 'playing') return;
    const gameData = room.gameData as PoolGameData;
    clearTimers(roomId);

    const ballPositions = world.getBallStates();
    const nextTurn: 0 | 1 = engineOutcome.switchTurn ? ((gameData.turn === 0 ? 1 : 0) as 0 | 1) : gameData.turn;

    const outcome: PoolOutcome = {
      ...engineOutcome,
      ballPositions,
      turn: nextTurn,
      // Engine doesn't model ball-in-hand placement yet — standard 8-ball
      // default (opponent gets ball in hand on any foul). Flag: verify this
      // matches whatever rule the old client-side outcome actually applied.
      ballInHand: engineOutcome.foul,
      playerGroups: [world.players[0].color, world.players[1].color],
      scores: [world.players[0].matchScore, world.players[1].matchScore],
    };

    const gameOver = outcome.gameWon;
    const winnerId = gameOver && outcome.winner !== null ? gameData.playerIds[outcome.winner] : null;

    const newGameData = buildGameData(outcome, gameData, ballPositions, gameOver, winnerId);
    gameStateManager.updateGameState(roomId, newGameData);

    // One authoritative message: the recording plus what it means. No
    // separate pool:shot:outcome round trip, no client ever asked to report.
    ns.to(roomId).emit('pool:shot:resolved', { trajectory, outcome, fromPlayerId });

    if (newGameData.gameOver) {
      const detail = (() => {
        if (outcome.foul && outcome.gameWon) return 'black ball potted on foul — opponent wins';
        if (isBlackBallPocketed(ballPositions) && !outcome.foul) return 'black ball potted legally';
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
    (_game: string, matchGroups: MatchGroup[], _config: any) => {
      const { players, sockets } = buildMatchPayload(matchGroups, ns);
      const [player1, player2] = players;
      const [p1Socket, p2Socket] = sockets;
      if (!player1 || !player2 || !p1Socket || !p2Socket) return;

      const ballPositions = makeInitialBallPositions();
      const initialGameData: PoolGameData = {
        ballPositions, turn: 0, foul: false, ballInHand: false,
        playerGroups: [null, null], scores: [0, 0],
        gameOver: false, winner: null, playerIds: [player1.id, player2.id],
        awaitingOutcome: false,
      };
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
        initialGameData,
        matchGroups,
      });
      p1Socket.emit('game:started', { roomId: room.id, playerId: player1.id, playerIndex: 0, players: publicPlayers(room.players), ballPositions });
      p2Socket.emit('game:started', { roomId: room.id, playerId: player2.id, playerIndex: 1, players: publicPlayers(room.players), ballPositions });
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

      // Reconnect: player already has an active room
      const existingRoom = gameStateManager.getRoomByPlayerId(playerId);
      if (existingRoom && existingRoom.state === 'playing') {
        const ok = gameStateManager.handleReconnect(playerId, socket.id);
        if (ok) {
          socket.join(existingRoom.id);
          const gd          = existingRoom.gameData as PoolGameData;
          const playerIndex = gd.playerIds.indexOf(playerId) as 0 | 1;
          socket.emit('game:reconnected', { roomId: existingRoom.id, playerId, playerIndex, players: existingRoom.players, gameData: gd });
          ns.to(existingRoom.id).emit('player:reconnected', { playerId });
          return;
        }
      }

      const ballPositions = makeInitialBallPositions();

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

      // 🛡️ power/rotation come straight off the wire and were fed into the
      // physics unchecked. On a real-money platform that means a modified
      // client could send NaN/Infinity (poisoning every ball's position)
      // or an enormous power (the engine moves the cue ball `power` px per
      // tick and only tests collisions at each tick's end point — far past
      // one ball diameter it simply passes through other balls). Same
      // ceiling the reference controllers use (MAX_POWER = 75).
      if (!Number.isFinite(data.power) || !Number.isFinite(data.rotation) || data.power <= 0) {
        socket.emit('error', { message: 'Invalid shot' });
        return;
      }
      const shotPower = Math.min(data.power, MAX_SHOT_POWER);

      clearTimers(data.roomId);

      const world = new HeadlessGameWorld(gd.ballPositions);
      // Carry over mid-match state — constructor always starts fresh player state
      world.players[0].color      = gd.playerGroups[0] as BallColor | null;
      world.players[1].color      = gd.playerGroups[1] as BallColor | null;
      world.players[0].matchScore = gd.scores[0];
      world.players[1].matchScore = gd.scores[1];
      world.turn = gd.turn;

      /**
       * 🐛 Real, pre-existing bug fixed here — confirmed live, and
       * confirmed to affect BOTH this new route and the original SDK
       * route identically, since neither client ever sent a placed
       * position and this handler never accepted one. The cue ball's
       * server-side position was NEVER updated when a player placed it
       * during ball-in-hand — world.shoot() always fired from whatever
       * position was last stored, not where the player actually placed
       * it, while the client visually showed the ball in the correct
       * spot. That mismatch is exactly "shot direction doesn't match
       * where I aimed."
       *
       * Trust is deliberately scoped tight, not accepted blindly — this
       * is a real-money platform. A client-supplied cueBallPos is only
       * ever applied when the SERVER'S OWN stored state (gd.ballInHand)
       * already agrees this player should be placing the ball. Outside
       * that window, any cueBallPos in the payload is silently ignored
       * — a client can't relocate the cue ball on an ordinary shot just
       * by including a position. Even inside that window, the position
       * still has to pass the exact same isValidPlacement check the
       * client's own UI already enforces (not overlapping another ball,
       * not in a pocket, not outside the rails) — reused directly from
       * the client's own pure physics helper, not reimplemented.
       */
      if (gd.ballInHand && data.cueBallPos) {
        const others = world.balls
          .filter(b => b !== world.white)
          .map(b => ({ x: b.pos.x, y: b.pos.y, inHole: b.inHole, isWhite: false }));
        if (isValidPlacement(data.cueBallPos, others)) {
          // 🐛 Real second bug, found from this exact log — position
          // alone isn't enough. The white ball just got pocketed (that
          // IS why ballInHand is true), so gd.ballPositions still has
          // it stored as visible:false, inHole:true from the moment it
          // went in. Reconstructing HeadlessGameWorld from that carries
          // those flags over untouched — moving .pos alone leaves it
          // still flagged as pocketed, which is exactly "ball no longer
          // visible" AND plausibly why ball-in-hand kept recurring
          // (collision/outcome logic still treating it as in a hole).
          world.white.pos     = { x: data.cueBallPos.x, y: data.cueBallPos.y };
          world.white.visible = true;
          world.white.inHole  = false;
        } else {
          socket.emit('error', { message: 'Invalid cue ball placement' });
          return;
        }
      }

      world.shoot(shotPower, data.rotation);
      const { outcome, trajectory } = world.runToCompletionRecorded();

      resolveHeadlessOutcome(data.roomId, world, outcome, trajectory, data.playerId);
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
      socket.emit('game:reconnected', { roomId: room.id, playerId: data.playerId, playerIndex, players: publicPlayers(room.players), gameData: gd });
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
      clearTimers(data.roomId);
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