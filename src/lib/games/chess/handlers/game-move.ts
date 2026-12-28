import { Socket, Namespace } from 'socket.io';
import { gameStateManager } from '@/lib/game-engine-multi/GameStateManager';
import { playMove } from '../play';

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

    // The rules, the clock and the match record are in play.ts (shared with the AFK timer's automatic move).
    const played = playMove(namespace, emitGameOver, data.roomId, data.playerId, data.move);
    if (!played.ok) socket.emit('error', { message: played.error });
  });
}
