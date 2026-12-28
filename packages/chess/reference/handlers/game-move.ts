import { Chess } from 'chess.js';
import { Socket, Namespace } from 'socket.io';
import { gameStateManager } from '@/lib/game-engine-multi/GameStateManager';
import { startMoveTimer } from '../timers';
import { markSessionEnded } from '../session';
import type { ChessGameData } from '../types';

export function registerGameMoveHandler(
  socket: Socket,
  namespace: Namespace,
  emitGameOver: (roomId: string, payload: { winner?: string; reason: string; pgn?: string }) => void
): void {

  socket.on('game:move', async (data: { roomId: string; move: string; playerId: string }) => {
    console.log(`[chess] game:move  roomId=${data.roomId} playerId=${data.playerId} move=${data.move}`);

    const room = gameStateManager.getRoom(data.roomId);
    if (!room) { socket.emit('error', { message: 'Room not found' }); return; }
    if (room.state !== 'playing') { socket.emit('error', { message: 'Game is not in progress' }); return; }

    const player = room.players[room.currentTurn];
    if (player.id !== data.playerId) { socket.emit('error', { message: 'Not your turn' }); return; }
    if (player.socketId !== socket.id) { socket.emit('error', { message: 'Not your socket' }); return; }

    const gameData = room.gameData as ChessGameData;

    try {
      const chess = new Chess(gameData.fen);
      const result = chess.move(data.move);
      if (!result) { socket.emit('error', { message: 'Invalid move' }); return; }

      const now = Date.now();
      const elapsed = now - gameData.lastMoveTime;
      const updatedTimers = { ...gameData.playerTimers };
      updatedTimers[player.id] = Math.max(0, updatedTimers[player.id] - elapsed);

      const newData: ChessGameData = {
        fen: chess.fen(), pgn: chess.pgn(),
        isCheck: chess.isCheck(), isCheckmate: chess.isCheckmate(),
        isDraw: chess.isDraw(), isStalemate: chess.isStalemate(),
        playerTimers: updatedTimers, lastMoveTime: now,
        afkTimeoutEnabled: gameData.afkTimeoutEnabled, sessionId: gameData.sessionId,
      };

      gameStateManager.updateGameState(data.roomId, newData, {
        from: result.from, to: result.to, piece: result.piece, san: result.san, playerId: data.playerId,
      });

      // Clock ran out on this move
      if (updatedTimers[player.id] <= 0) {
        const winner = room.players[room.currentTurn === 0 ? 1 : 0];
        gameStateManager.endGame(data.roomId, winner.id);
        emitGameOver(data.roomId, { winner: winner.id, reason: 'timeout', pgn: chess.pgn() });
        return;
      }

      gameStateManager.switchTurn(data.roomId);
      startMoveTimer(data.roomId, namespace);

      namespace.to(data.roomId).emit('game:move:made', {
        move: result, fen: chess.fen(), currentTurn: room.currentTurn,
        isCheck: newData.isCheck, moveHistory: room.moveHistory, playerTimers: newData.playerTimers,
      });
      namespace.to(data.roomId).emit('chess:afk_warning_cleared');

      if (chess.isGameOver()) {
        let winner: string | undefined, reason: string;
        if (chess.isCheckmate()) { winner = player.id; reason = 'checkmate'; }
        else if (chess.isStalemate()) { reason = 'stalemate'; }
        else if (chess.isDraw()) { reason = 'draw'; }
        else { reason = 'game over'; }
        gameStateManager.endGame(data.roomId, winner);
        emitGameOver(data.roomId, { winner, reason, pgn: chess.pgn() });
        return;
      }
    } catch {
      socket.emit('error', { message: 'Invalid move' });
    }
  });
}
