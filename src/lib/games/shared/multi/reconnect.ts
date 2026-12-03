import type { Socket } from 'socket.io';

/**
 * A player asked to take their seat back and cannot: the match is over (it finished while they were away — for instance because
 * the reconnect window ran out — or its room no longer exists). Says so in a way a client can act on, instead of only a generic
 * error: the client's own server (the tenant) is the one that knows how the match ended, so it should ask that, not wait on a
 * game that is gone. The reason is deliberately just "match_over": nothing about who won or why is revealed here.
 *
 * The plain `error` is kept for clients that only know that.
 */
export function replyReconnectFailed(socket: Pick<Socket, 'emit'>): void {
  socket.emit('game:reconnect:failed', { reason: 'match_over' });
  socket.emit('error', { message: 'Reconnection failed' });
}
