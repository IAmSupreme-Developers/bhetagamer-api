import { Socket, Namespace } from 'socket.io';
import { isAuthorizedPlayer } from '@/lib/socket/session-auth';
import { registerSpectatorHandlers, cleanupSpectatorOnDisconnect } from '../../shared/multi/socket-base';
import { publicPlayers, seatOfSocket, drawAcceptError } from '../../shared/multi/seat-guards';
import { replyReconnectFailed } from '../../shared/multi/reconnect';
import { gameStateManager } from '@/lib/game-engine-multi/GameStateManager';
import { GroupMatchmaker } from '@/lib/game-engine-multi/GroupMatchmakerV2';
import { startMoveTimer } from '../timers';
import { afkState } from '../timers';
import { logAction } from '../record';
import type { ChessGameData } from '../types';

const RECONNECT_TIMEOUT_MS = 60_000;

export function registerGameControlHandlers(
  socket: Socket,
  namespace: Namespace,
  emitGameOver: (roomId: string, payload: { winner?: string; reason: string; pgn?: string }) => void,
  matchmaker?: GroupMatchmaker,
): void {

  socket.on('game:resign', (data: { roomId: string; playerId: string }) => {
    const room = gameStateManager.getRoom(data.roomId);
    if (!room) return;
    const idx = room.players.findIndex(p => p.id === data.playerId);
    if (idx === -1) return;
    // A resignation after the game has ended (or been stopped) must not end it a second time: without this a late resign reported
    // `game.ended` twice.
    if (room.state !== 'playing' && room.state !== 'paused') return;
    // Previously trusted data.playerId with no ownership check at all —
    // anyone who knew a roomId + playerId could resign on someone else's
    // behalf. Same guarantee game-move.ts already uses for moves.
    if (room.players[idx].socketId !== socket.id) {
      socket.emit('error', { message: 'Not your seat' });
      return;
    }
    const winner = room.players[idx === 0 ? 1 : 0];
    logAction(room.gameData as ChessGameData, { type: 'resign', color: idx === 0 ? 'white' : 'black' });
    gameStateManager.endGame(data.roomId, winner.id);
    emitGameOver(data.roomId, { winner: winner.id, reason: 'resignation', pgn: (room.gameData as ChessGameData).pgn });
  });

  socket.on('game:draw:offer', (data: { roomId: string; playerId: string }) => {
    const room = gameStateManager.getRoom(data.roomId);
    if (!room) return;
    const idx = room.players.findIndex(p => p.id === data.playerId);
    if (idx === -1) return;
    if (room.players[idx].socketId !== socket.id) {
      socket.emit('error', { message: 'Not your seat' });
      return;
    }
    if (room.state !== 'playing') return;
    const opponent = room.players[idx === 0 ? 1 : 0];
    // Remember the offer on the server: accepting only works against a real, recent offer from the other player.
    gameStateManager.updateGameState(data.roomId, { drawOffer: { by: data.playerId, ply: room.moveHistory.length } });
    namespace.to(opponent.socketId).emit('game:draw:offered', { by: data.playerId });
  });

  socket.on('game:draw:accept', (data: { roomId: string }) => {
    const room = gameStateManager.getRoom(data.roomId);
    if (!room) return;
    // Who is accepting is the seat THIS socket holds — never something the client says. (This used to check nothing at all:
    // any socket holding any player token could end any game as a draw, and a draw refunds the stakes.)
    const seat = seatOfSocket(room.players, socket.id);
    if (!seat) { socket.emit('error', { message: 'Not your seat' }); return; }
    if (room.state !== 'playing') { socket.emit('error', { message: 'Game is not in progress' }); return; }
    // ...and there must be an offer from the other player to accept. Without one, a player who was losing could simply
    // "accept" and take their stake back.
    const problem = drawAcceptError((room.gameData as ChessGameData).drawOffer, seat.id, room.moveHistory.length);
    if (problem) { socket.emit('error', { message: problem }); return; }
    logAction(room.gameData as ChessGameData, { type: 'draw' });
    gameStateManager.endGame(data.roomId);
    emitGameOver(data.roomId, { reason: 'draw by agreement', pgn: (room.gameData as ChessGameData).pgn });
  });

  // Same handler every other game uses — including the session check chess used to skip,
  // so knowing a roomId is no longer enough to watch someone else's game.
  registerSpectatorHandlers(socket, namespace, (room) => ({ fen: (room.gameData as ChessGameData).fen }));

  socket.on('game:reconnect', (data: { playerId: string }) => {
    // handleReconnect() rebinds the seat's socketId to whichever socket
    // calls this — unguarded, that lets any connection with a valid
    // session token steal any seat just by naming the victim's playerId.
    // Every socketId-based ownership check downstream (resign, draw
    // offer, move) only holds if this gate holds first.
    if (!isAuthorizedPlayer(socket, data.playerId)) {
      socket.emit('error', { message: 'playerId not recognized for this session' });
      return;
    }
    const success = gameStateManager.handleReconnect(data.playerId, socket.id);
    if (!success) { replyReconnectFailed(socket); return; }
    const room = gameStateManager.getRoomByPlayerId(data.playerId);
    if (!room) { replyReconnectFailed(socket); return; }
    socket.join(room.id);

    // Reset lastMoveTime so clock deduction doesn't include disconnect duration
    const gd = room.gameData as ChessGameData;
    gameStateManager.updateGameState(room.id, { ...gd, lastMoveTime: Date.now() });

    const playerIndex = room.players.findIndex(p => p.id === data.playerId);
    socket.emit('game:reconnected', {
      roomId: room.id, playerId: data.playerId, players: publicPlayers(room.players),
      color: playerIndex === 0 ? 'white' : 'black', fen: gd.fen,
      currentTurn: room.currentTurn, moveHistory: room.moveHistory,
      afkWarning: afkState.get(room.id) ?? null,
    });
    namespace.to(room.id).emit('player:reconnected', { playerId: data.playerId });

    // Restart timers — AFK and clock must reflect current state after reconnect
    if (room.state === 'playing') startMoveTimer(room.id, namespace);
  });

  socket.on('afk:check', (data: { roomId: string }) => {
    socket.emit('afk:status', afkState.get(data.roomId) ?? null);
  });

  socket.on('disconnect', () => {
    console.log(`[chess] disconnect ${socket.id}`);
    cleanupSpectatorOnDisconnect(socket, namespace);
    const room = gameStateManager.getRoomBySocketId(socket.id);
    if (room) {
      namespace.to(room.id).emit('player:disconnected', { playerId: room.players.find(p => p.socketId === socket.id)?.id });
      gameStateManager.handleDisconnect(socket.id, RECONNECT_TIMEOUT_MS);

      const player = room.players.find(p => p.socketId === socket.id);
      const sessionId = room.gameData?.sessionId;
      if (sessionId && player) {
        const remaining = room.players.map(p => ({ id: p.id, displayName: p.username }));
        import('../../../gaas/events').then(({ dispatchWebhook }) =>
          dispatchWebhook({ sessionId, game: 'chess', event: 'player.left', extra: { matchId: room.id, playerId: player.id, players: remaining } })
        ).catch(() => {});
      }
    } else {
      if (matchmaker) {
        matchmaker.leaveQueueBySocketId('chess', socket.id);
      }
    }
  });
}
