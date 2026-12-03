/**
 * Small pure rules shared by every game's socket handlers. No imports on purpose: nothing here touches the
 * database, Redis or socket.io, so each rule can be unit-tested on its own (test/seat-guards.test.ts).
 */

/** The parts of a seated player these rules read. */
export interface SeatLike {
  id: string;
  socketId: string;
}

/** What one player looks like to everyone else in a room (including spectators). */
export interface PublicPlayer {
  id: string;
  username: string;
  elo?: number;
  color?: string;
  groupId?: string;
}

/**
 * True only when `playerId` is a seat in the room AND `socketId` is the socket that holds it. `socketId` must come from
 * the server's own socket (`socket.id`), never from the client, so it cannot be forged.
 */
export function holdsSeat(players: SeatLike[], socketId: string, playerId: string): boolean {
  return players.some((p) => p.id === playerId && p.socketId === socketId);
}

/** The seat this socket holds, if any. */
export function seatOfSocket<T extends SeatLike>(players: T[], socketId: string): T | undefined {
  return players.find((p) => p.socketId === socketId);
}

/**
 * A player as others may see them. A WHITELIST, so a field added to a room's player later is not sent to clients unless it is
 * added here: socket ids stay on the server (they are how the server addresses a seat), and so do the bot markers
 * (`isBot`, `difficulty`, `botId`) — a player must not be able to tell that an opponent is a bot from what the room sends.
 */
export function publicPlayer(p: { id: string; username: string; elo?: number; color?: string; groupId?: string }): PublicPlayer {
  const out: PublicPlayer = { id: p.id, username: p.username };
  if (p.elo !== undefined) out.elo = p.elo;
  if (p.color !== undefined) out.color = p.color;
  if (p.groupId !== undefined) out.groupId = p.groupId;
  return out;
}

export const publicPlayers = (players: Array<Parameters<typeof publicPlayer>[0]>): PublicPlayer[] => players.map(publicPlayer);

// ── Draw offers (chess) ──────────────────────────────────────────────────────────────────────────────

/** A draw offered by `by`, made when `ply` moves had been played. */
export interface DrawOffer {
  by: string;
  ply: number;
}

/**
 * Why a draw cannot be accepted, or null when it can. A draw needs an offer from the OTHER player, and an offer only lasts
 * for the offerer's own next move and the opponent's reply window: it stands while at most ONE more move has been played,
 * and lapses once the player it was made to has moved on (a move is the usual way to say no).
 */
export function drawAcceptError(offer: DrawOffer | undefined, acceptingId: string, movesPlayed: number): string | null {
  if (!offer) return 'There is no draw offer to accept';
  if (offer.by === acceptingId) return 'You cannot accept your own draw offer';
  if (movesPlayed - offer.ply > 1) return 'That draw offer has expired';
  return null;
}
