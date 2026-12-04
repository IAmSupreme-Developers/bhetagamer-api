import { io } from 'socket.io-client';
import type { SocketLike } from './session';

/**
 * The real connection: same origin as the page (the custom server serves the pages and Socket.IO together),
 * namespace /tictactoe, path /socket/io. Set NEXT_PUBLIC_BETA_GAMER_SOCKET_URL only if the pages are hosted
 * somewhere other than the game server.
 *
 * The token goes in `auth` (read by attachSessionAuth at the handshake). It is checked only then, so a token that
 * expires mid-match does not end the match; it only matters if the player has to reconnect after it expired.
 */
export function createTictactoeSocket(token: string): SocketLike {
  const base = process.env.NEXT_PUBLIC_BETA_GAMER_SOCKET_URL || window.location.origin;
  const socket = io(`${base.replace(/\/$/, '')}/tictactoe`, {
    path: '/socket/io',
    auth: { token },
    autoConnect: false,
    reconnection: true,
    reconnectionDelayMax: 5000,
  });
  return socket as unknown as SocketLike;
}
