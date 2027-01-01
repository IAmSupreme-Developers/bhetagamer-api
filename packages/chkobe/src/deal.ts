import { CHKOBE_RULES } from './rules';

/** The deck every chkobe match is dealt from: 52 cards and two jokers. */
export const CHKOBE_DECK_SIZE = 54;

/** How a table is dealt: `handSize` cards to every player, one card turned up to play over, the rest is the draw pile. */
export type DealPlan =
  | { ok: true; handSize: number; starter: 1; drawPile: number }
  | { ok: false; reason: 'too_few_players' | 'deck_too_small' };

/**
 * How many cards each player is dealt at a table of `playerCount`, whatever the table looks like (1v1, 1v1v1v1, 2v2v2v2, ...): every player
 * gets `initialHandSize` (7 by default) cards, or fewer when the deck cannot give that many to everyone and still leave one card to turn up and
 * play over. Everyone always gets the same number. Nothing is dealt (`ok: false`) when even one card each does not fit, so a table that cannot
 * be dealt fails to start instead of starting with missing cards. Pure: nothing random, and the same answer for every client.
 *
 * With the default 7: up to 7 players are dealt 7 each (a table of 4 is exactly as it always was), 8 players 6 each, 9 players 5 each.
 */
export function dealPlan(playerCount: number, initialHandSize: number = CHKOBE_RULES.initialHandSize): DealPlan {
  if (!Number.isInteger(playerCount) || playerCount < 2) return { ok: false, reason: 'too_few_players' };
  const wanted = Number.isInteger(initialHandSize) && initialHandSize >= 1 ? initialHandSize : CHKOBE_RULES.initialHandSize;
  const handSize = Math.min(wanted, Math.floor((CHKOBE_DECK_SIZE - 1) / playerCount));
  if (handSize < 1) return { ok: false, reason: 'deck_too_small' };
  return { ok: true, handSize, starter: 1, drawPile: CHKOBE_DECK_SIZE - 1 - handSize * playerCount };
}
