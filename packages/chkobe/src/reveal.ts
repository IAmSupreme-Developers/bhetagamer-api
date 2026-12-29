import type { ChkobeAction } from './record';
import type { Card, ChkobeTable } from './types';

/**
 * The cards a match kept secret while it was played: what each player was dealt and every card they took from the deck. The public record
 * (buildMatchRecord) has only counts, on purpose, so it can be shown to anyone. A reveal is the other half. It is made by the server when a
 * match ends and is meant for the tenant only, never for the table while the match is on, because it is exactly the hidden information.
 *
 * With a player's own reveal and the public record, that player's hand at every moment of the match can be rebuilt (handsOf), which is what a
 * game review needs to say what they could have played. Nothing else is needed: a player only ever knew their own cards, so a fair review
 * treats everyone else's as unknown. A tenant that wants to protect the other players' cards sends `revealFor(reveal, [playerId])`.
 */
export interface ChkobeReveal {
  /** Each player's cards right after the deal, by player id (as many cards as the setup's `handCount`). */
  dealt: Record<string, Card[]>;
  /**
   * Cards taken from the deck, in the order it happened. `at` is the index in the record's `moves` of the `draw` or `penalty` action that took
   * them; `cards` has exactly that action's `count` cards, in the order they were drawn.
   */
  drawn: Array<{ at: number; playerId: string; cards: Card[] }>;
}

export type RevealRejection =
  | 'bad_reveal' | 'unknown_player' | 'wrong_hand_size' | 'bad_card' | 'duplicate_card' | 'card_on_table'
  | 'bad_draw' | 'missing_draw' | 'card_not_in_hand' | 'hand_count_mismatch';

export type RevealCheck = { ok: true } | { ok: false; reason: RevealRejection; /** Index in `moves` of the action where it broke (-1 when it is about the deal). */ at: number; playerId?: string };

/** What a reveal is checked against: the record's start, its actions and (when known) the table at its end. */
export interface RevealRecord {
  setup: { table: ChkobeTable };
  moves: ReadonlyArray<ChkobeAction>;
  snapshot?: { table: ChkobeTable };
}

const SUITS = ['hearts', 'diamonds', 'spades', 'clubs'];
const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

/** True for one of the 54 cards of the deck, written exactly as the server writes it. */
export function isDeckCard(value: unknown): value is Card {
  if (typeof value !== 'object' || value === null) return false;
  const c = value as Record<string, unknown>;
  if (c.isJoker === true) return c.rank === 'JOKER' && (c.suit === 'red' || c.suit === 'black') && c.id === `JOKER_${c.suit}`;
  return c.isJoker === false && typeof c.rank === 'string' && RANKS.indexOf(c.rank) !== -1 && typeof c.suit === 'string' && SUITS.indexOf(c.suit) !== -1 && c.id === `${c.rank}_${c.suit}`;
}

/** A copy of the reveal with only these players' cards: what a tenant sends along when a player asks for a review of their own match. */
export function revealFor(reveal: ChkobeReveal, playerIds: ReadonlyArray<string>): ChkobeReveal {
  const dealt: Record<string, Card[]> = {};
  for (const id of playerIds) if (Object.prototype.hasOwnProperty.call(reveal.dealt, id)) dealt[id] = reveal.dealt[id]!.map((c) => ({ ...c }));
  return {
    dealt,
    drawn: reveal.drawn.filter((d) => playerIds.indexOf(d.playerId) !== -1).map((d) => ({ at: d.at, playerId: d.playerId, cards: d.cards.map((c) => ({ ...c })) })),
  };
}

export type HandsResult = { ok: true; /** `hands[i]` is the player's hand just before action `i`; the last entry is the hand at the end. */ hands: Card[][] } | { ok: false; reason: RevealRejection; at: number; playerId: string };

/**
 * One player's hand before each action of the record, rebuilt from their reveal: the cards they were dealt, plus the cards of each of their
 * draws and penalties, minus each card they played. Refuses a reveal that does not fit the record (a card played that was not in the hand, a draw with
 * the wrong number of cards, a missing draw, a card twice in one hand): the cards of a reveal must be the ones the record says were played.
 * A player who was removed has an unchanged hand from then on (the record allows no action of theirs after it).
 */
export function handsOf(record: RevealRecord, reveal: ChkobeReveal, playerId: string): HandsResult {
  const fail = (reason: RevealRejection, at: number): HandsResult => ({ ok: false, reason, at, playerId });
  if (!reveal || typeof reveal !== 'object' || typeof reveal.dealt !== 'object' || reveal.dealt === null || !Array.isArray(reveal.drawn)) return fail('bad_reveal', -1);
  const seat = record.setup.table.players.find((p) => p.id === playerId);
  if (!seat || !Object.prototype.hasOwnProperty.call(reveal.dealt, playerId)) return fail('unknown_player', -1);
  const dealt = reveal.dealt[playerId];
  if (!Array.isArray(dealt)) return fail('bad_reveal', -1);
  if (dealt.length !== seat.handCount) return fail('wrong_hand_size', -1);
  if (!dealt.every(isDeckCard)) return fail('bad_card', -1);
  const ids = new Set<string>();
  const table = new Set(record.setup.table.discardPile.map((c) => c.id));
  for (const c of dealt) {
    if (ids.has(c.id)) return fail('duplicate_card', -1);
    if (table.has(c.id)) return fail('card_on_table', -1);
    ids.add(c.id);
  }

  const byAction = new Map<number, Card[]>();
  for (const d of reveal.drawn) {
    if (!d || typeof d !== 'object' || d.playerId !== playerId) continue;
    if (!Number.isInteger(d.at) || d.at < 0 || d.at >= record.moves.length || !Array.isArray(d.cards) || byAction.has(d.at)) return fail('bad_draw', Number.isInteger(d.at) ? d.at : -1);
    byAction.set(d.at, d.cards);
  }

  let hand: Card[] = dealt.map((c) => ({ ...c }));
  const hands: Card[][] = [];
  for (let i = 0; i < record.moves.length; i++) {
    hands.push(hand.map((c) => ({ ...c })));
    const a = record.moves[i]!;
    if (a.playerId !== playerId) {
      if (byAction.has(i)) return fail('bad_draw', i); // cards listed for an action that is not this player's draw
      continue;
    }
    if (a.type === 'play') {
      const at = hand.findIndex((c) => c.id === a.card.id);
      if (at === -1) return fail('card_not_in_hand', i);
      hand = hand.slice(0, at).concat(hand.slice(at + 1));
      if (byAction.has(i)) return fail('bad_draw', i);
    } else if (a.type === 'draw' || a.type === 'penalty') {
      const cards = byAction.get(i);
      if (!cards) { if (a.count === 0) continue; return fail('missing_draw', i); }
      if (cards.length !== a.count) return fail('bad_draw', i);
      if (!cards.every(isDeckCard)) return fail('bad_card', i);
      for (const c of cards) if (hand.some((h) => h.id === c.id) || cards.filter((x) => x.id === c.id).length > 1) return fail('duplicate_card', i);
      hand = hand.concat(cards.map((c) => ({ ...c })));
    } else if (byAction.has(i)) {
      return fail('bad_draw', i);
    }
  }
  hands.push(hand.map((c) => ({ ...c })));
  return { ok: true, hands };
}

/**
 * Checks a reveal against the public record it belongs to: for every player in the reveal, the cards fit the record (see handsOf), no card sits in two revealed hands
 * at the same moment, and the hand at the end has the size the final table says. The cards of players who are not in the reveal are not checked (they are unknown).
 */
export function verifyReveal(record: RevealRecord, reveal: ChkobeReveal): RevealCheck {
  if (!reveal || typeof reveal !== 'object' || typeof reveal.dealt !== 'object' || reveal.dealt === null || Array.isArray(reveal.dealt) || !Array.isArray(reveal.drawn)) return { ok: false, reason: 'bad_reveal', at: -1 };
  const players = Object.keys(reveal.dealt);
  const known = new Set(record.setup.table.players.map((p) => p.id));
  const all: Array<{ id: string; hands: Card[][] }> = [];
  for (const id of players) {
    if (!known.has(id)) return { ok: false, reason: 'unknown_player', at: -1, playerId: id };
    const r = handsOf(record, reveal, id);
    if (!r.ok) return { ok: false, reason: r.reason, at: r.at, playerId: id };
    all.push({ id, hands: r.hands });
  }
  for (const d of reveal.drawn) if (d && typeof d === 'object' && typeof d.playerId === 'string' && !Object.prototype.hasOwnProperty.call(reveal.dealt, d.playerId)) return { ok: false, reason: 'unknown_player', at: Number.isInteger(d.at) ? d.at : -1, playerId: d.playerId };
  // no card in two revealed hands at once
  for (let i = 0; i <= record.moves.length; i++) {
    const seen = new Map<string, string>();
    for (const p of all) for (const c of p.hands[i]!) {
      const other = seen.get(c.id);
      if (other !== undefined && other !== p.id) return { ok: false, reason: 'duplicate_card', at: Math.min(i, Math.max(0, record.moves.length - 1)), playerId: p.id };
      seen.set(c.id, p.id);
    }
  }
  if (record.snapshot) {
    for (const p of all) {
      const end = record.snapshot.table.players.find((t) => t.id === p.id);
      if (end && p.hands[record.moves.length]!.length !== end.handCount) return { ok: false, reason: 'hand_count_mismatch', at: record.moves.length - 1, playerId: p.id };
    }
  }
  return { ok: true };
}
