import { CHKOBE_RULES } from './rules';
import type { ChkobeRules } from './rules';
import { isTeamFinished, playerTeam, resolveWinnersByScore } from './teams';
import type {
  Card, ChkobeEvent, ChkobeTable, CheckResult, DrawOptions, DrawPlan, DrawResult, Play, PlayOptions, PlayResult,
  PublicPlayer, Suit,
} from './types';

// ── Small helpers ────────────────────────────────────────────────────────────────────────────────

/** A copy of the table with only the public fields (a server `publicState` may carry a `hand` on players: dropped). */
export function cloneTable(table: ChkobeTable): ChkobeTable {
  return {
    discardPile: table.discardPile.slice(),
    deckCount: table.deckCount,
    currentTurn: table.currentTurn,
    activeSuit: table.activeSuit,
    pendingPickup: table.pendingPickup ? { ...table.pendingPickup } : null,
    finishedPlayers: table.finishedPlayers.slice(),
    gameOver: table.gameOver,
    winners: table.winners.slice(),
    players: table.players.map((p): PublicPlayer => {
      const copy: PublicPlayer = { id: p.id, handCount: p.handCount, declaredCheck: p.declaredCheck };
      if (p.position !== undefined) copy.position = p.position;
      return copy;
    }),
  };
}

export function topCard(table: ChkobeTable): Card | undefined {
  return table.discardPile[table.discardPile.length - 1];
}

/** Index of the player `offset` seats on from `from`, following the turn direction. */
function dirOffset(table: ChkobeTable, rules: ChkobeRules, from: number, offset: number): number {
  const dir = rules.turnDirection === 'counter_clockwise' ? -1 : 1;
  const total = table.players.length;
  return (((from + dir * offset) % total) + total) % total;
}

function defaultGroups(table: ChkobeTable): string[][] {
  return table.players.map((p) => [p.id]);
}

// ── Can this card be played? ─────────────────────────────────────────────────────────────────────

/** Whether `card` may be played right now by `playerId` (false if it is not their turn or the game is over). */
export function canPlay(table: ChkobeTable, card: Card, playerId: string, rules: ChkobeRules = CHKOBE_RULES): boolean {
  if (table.gameOver) return false;
  const player = table.players[table.currentTurn];
  if (!player || player.id !== playerId) return false;

  const top = topCard(table);
  if (!top) return false;
  const { matchRules, specialCards, suitRules } = rules;

  // A wild joker can always be played, even on a pickup you owe (the original engine's rule, kept as an option).
  if (card.isJoker && specialCards['JOKER']?.wild) return true;

  // Wild ranks (J) are playable on any card, unless a pickup is waiting.
  if (rules.wildRanks?.includes(card.rank as string) && !table.pendingPickup) return true;

  // With a pickup waiting, only stackable / counter / passer cards are allowed.
  if (table.pendingPickup) {
    const topRule = specialCards[top.rank];
    if (!topRule?.stackable) return false;
    const allowed = [...(topRule.stackableWith ?? []), ...(topRule.counters ?? []), ...(topRule.passers ?? [])];
    return allowed.includes(card.rank);
  }

  // A joker that is not wild goes on another joker (either colour), or on a card of its own colour.
  if (card.isJoker && top.isJoker) return true;

  // The suit a J asked for, else the top card's suit (a joker stands for its colour's two suits).
  const effectiveSuit =
    table.activeSuit ?? (top.isJoker ? (top.suit === 'red' ? suitRules.JOKER_RED : suitRules.JOKER_BLACK) : [top.suit as Suit]);
  const wanted: readonly string[] = Array.isArray(effectiveSuit) ? effectiveSuit : [effectiveSuit];
  // The suits this card counts as: its own, or for a joker its colour's two suits.
  const cardSuits: readonly string[] = card.isJoker ? (card.suit === 'red' ? suitRules.JOKER_RED : suitRules.JOKER_BLACK) : [card.suit as string];
  const suitMatch = cardSuits.some((s) => wanted.includes(s));

  if (matchRules.canMatchBySuit && suitMatch) return true;
  if (matchRules.canMatchByRank && card.rank === top.rank) return true;
  return false;
}

/** The cards in `hand` that `playerId` may play right now (what a UI highlights). */
export function legalPlays(table: ChkobeTable, hand: readonly Card[], playerId: string, rules: ChkobeRules = CHKOBE_RULES): Card[] {
  return hand.filter((card) => canPlay(table, card, playerId, rules));
}

/** True when playing a card would leave the player with one card, so "check" has to be called (when the rules require it). */
export function mustDeclareCheck(table: ChkobeTable, playerId: string, rules: ChkobeRules = CHKOBE_RULES): boolean {
  const player = table.players.find((p) => p.id === playerId);
  return !!player && player.handCount === 2 && rules.checkRequired;
}

// ── Playing a card ───────────────────────────────────────────────────────────────────────────────

/**
 * Play a card. Never mutates `table`. The caller has checked that the card is in the player's hand
 * (the table does not know hands); everything else comes from the public state.
 */
export function applyPlay(table: ChkobeTable, play: Play, rules: ChkobeRules = CHKOBE_RULES, options: PlayOptions = {}): PlayResult {
  if (table.gameOver) return { ok: false, reason: 'game_over' };
  const idx = table.players.findIndex((p) => p.id === play.playerId);
  if (idx === -1) return { ok: false, reason: 'player_not_found' };
  if (idx !== table.currentTurn) return { ok: false, reason: 'not_your_turn' };
  if (table.players[idx]!.handCount <= 0) return { ok: false, reason: 'no_cards' };
  const card = play.card;
  if (!canPlay(table, card, play.playerId, rules)) return { ok: false, reason: 'invalid_card' };

  const next = cloneTable(table);
  const events: ChkobeEvent[] = [];
  const player = next.players[idx]!;
  const previousTop = topCard(table)!;

  player.handCount -= 1;
  next.discardPile.push(card);
  next.activeSuit = null;
  events.push({ type: 'played', playerId: play.playerId, card });

  const rule = rules.specialCards[card.rank];

  if (next.pendingPickup) {
    // A pickup is waiting: the card either counters it, passes it on, or stacks onto it. The rule that counts is the
    // top card's (the card the pickup came from), not the card just played.
    const topRule = rules.specialCards[previousTop.rank];
    if (topRule?.counters?.includes(card.rank)) {
      next.pendingPickup = null;
      events.push({ type: 'pickup_countered' });
    } else if (topRule?.passers?.includes(card.rank)) {
      next.pendingPickup.targetPlayerIndex = dirOffset(next, rules, table.currentTurn, 1);
      events.push({ type: 'pickup_passed', targetPlayerIndex: next.pendingPickup.targetPlayerIndex });
    } else if (topRule?.stackableWith?.includes(card.rank) && rule?.action === 'draw') {
      next.pendingPickup.total += rule.amount ?? 0;
      next.pendingPickup.targetPlayerIndex = dirOffset(next, rules, table.currentTurn, 1);
      events.push({ type: 'pickup_stacked', total: next.pendingPickup.total, targetPlayerIndex: next.pendingPickup.targetPlayerIndex });
    }
  } else if (rule) {
    if (rule.action === 'draw') {
      next.pendingPickup = { total: rule.amount ?? 0, targetPlayerIndex: dirOffset(next, rules, table.currentTurn, 1) };
      events.push({ type: 'pickup_started', total: next.pendingPickup.total, targetPlayerIndex: next.pendingPickup.targetPlayerIndex });
    } else if (rule.action === 'change_suit') {
      next.activeSuit = play.declaredSuit ?? null;
      events.push({ type: 'suit_changed', suit: next.activeSuit });
    }
  }

  // Emptying the hand finishes the player (and may end the game).
  if (player.handCount === 0) {
    const settled = finishPlayer(next, idx, rules, options, events);
    if (!settled) return { ok: false, reason: 'hands_required' };
    if (next.gameOver) return { ok: true, table: next, events };
  }

  // Advance the turn.
  if (rule?.action === 'skip' && !next.pendingPickup) {
    next.currentTurn = dirOffset(next, rules, next.currentTurn, 2); // skip the next player
  } else if (next.pendingPickup) {
    next.currentTurn = next.pendingPickup.targetPlayerIndex; // jump to whoever owes the pickup
  } else {
    next.currentTurn = dirOffset(next, rules, next.currentTurn, 1);
  }
  return { ok: true, table: next, events };
}

/** Marks a player as finished and settles the win condition. Returns false only when weighted_score lacks the hands. */
function finishPlayer(next: ChkobeTable, idx: number, rules: ChkobeRules, options: PlayOptions, events: ChkobeEvent[]): boolean {
  const player = next.players[idx]!;
  const groups = options.groups ?? defaultGroups(next);
  player.position = next.finishedPlayers.length + 1;
  next.finishedPlayers.push(player.id);
  events.push({ type: 'finished', playerId: player.id, position: player.position });

  const finishedSet = new Set(next.finishedPlayers);
  const team = playerTeam(groups, player.id);

  if (rules.winCondition === 'first_empty') {
    // Several places are only played for when everyone is on their own; with teams the first to empty still wins for the whole team.
    const solo = groups.every((g) => g.length === 1);
    const paid = solo && typeof rules.placesPaid === 'number' && Number.isInteger(rules.placesPaid) && rules.placesPaid > 1 ? rules.placesPaid : 1;
    if (paid > 1) {
      const remaining = next.players.filter((p) => p.handCount > 0);
      // Play on until the places that count are decided (or only one player is left, who takes the last place).
      if (next.finishedPlayers.length < paid && remaining.length > 1) return true;
      if (remaining.length === 1) {
        remaining[0]!.position = next.players.length;
        next.finishedPlayers.push(remaining[0]!.id);
      }
      next.gameOver = true;
      next.winners = next.finishedPlayers.slice();
      events.push({ type: 'game_over', winners: next.winners.slice() });
      return true;
    }
    // Any teammate emptying their hand wins for the whole team.
    next.gameOver = true;
    next.winners = team.slice();
    events.push({ type: 'game_over', winners: next.winners.slice() });
    return true;
  }

  if (rules.winCondition === 'last_standing') {
    // A team wins only when all its members have finished.
    if (!isTeamFinished(groups, player.id, finishedSet)) return true;
    const remaining = next.players.filter((p) => p.handCount > 0);
    if (remaining.length <= 1) {
      if (remaining.length === 1) {
        remaining[0]!.position = next.players.length;
        next.finishedPlayers.push(remaining[0]!.id);
      }
      next.gameOver = true;
      next.winners = next.finishedPlayers.slice();
      events.push({ type: 'game_over', winners: next.winners.slice() });
    }
    return true;
  }

  if (rules.winCondition === 'weighted_score') {
    if (!options.hands) return false;
    const weights = rules.cardWeights;
    const weight = (c: Card) => weights[c.rank] ?? weights['default'] ?? 1;
    const handWeight = (id: string) => {
      const p = next.players.find((pl) => pl.id === id);
      return p ? (options.hands![id] ?? []).reduce((sum, c) => sum + weight(c), 0) : 0;
    };
    next.gameOver = true;
    // Lower combined hand weight is better; negate so the "highest score wins" helper picks the lowest weight.
    next.winners = resolveWinnersByScore(groups, (id) => -handWeight(id));
    events.push({ type: 'game_over', winners: next.winners.slice() });
  }
  return true;
}

// ── Drawing ──────────────────────────────────────────────────────────────────────────────────────

/** What a draw by `playerId` would be right now, and how many cards the server has to take from the deck. */
export function drawPlan(table: ChkobeTable, playerId: string, rules: ChkobeRules = CHKOBE_RULES): DrawPlan {
  if (table.gameOver) return { ok: false, reason: 'game_over' };
  const idx = table.players.findIndex((p) => p.id === playerId);
  if (idx === -1) return { ok: false, reason: 'player_not_found' };
  if (idx !== table.currentTurn) return { ok: false, reason: 'not_your_turn' };
  if (table.pendingPickup && table.pendingPickup.targetPlayerIndex === idx) {
    return { ok: true, kind: 'pickup', count: table.pendingPickup.total };
  }
  return { ok: true, kind: 'voluntary', count: rules.drawOnNoMatch };
}

/**
 * The table after `playerId` drew `drawn` cards (the server decides which cards; the table only counts them).
 * Absorbing a pending pickup clears it. A draw always ends the turn. Drawing clears the player's "check" flag.
 */
export function applyDraw(
  table: ChkobeTable,
  playerId: string,
  drawn: number,
  rules: ChkobeRules = CHKOBE_RULES,
  options: DrawOptions = {},
): DrawResult {
  const plan = drawPlan(table, playerId, rules);
  if (!plan.ok) return { ok: false, reason: plan.reason };
  if (!Number.isInteger(drawn) || drawn < 0) return { ok: false, reason: 'bad_count' };

  const next = cloneTable(table);
  const idx = next.currentTurn;
  const player = next.players[idx]!;
  player.handCount += drawn;
  player.declaredCheck = false;
  if (plan.kind === 'pickup') next.pendingPickup = null;
  next.currentTurn = dirOffset(next, rules, next.currentTurn, 1);
  applyDeckEffects(next, table, drawn, options);
  return { ok: true, table: next, events: [{ type: 'drew', playerId, count: drawn, absorbedPickup: plan.kind === 'pickup' }] };
}

/** The "check" penalty: the player draws `drawn` cards (the rules say how many) without the turn changing. */
export function applyPenalty(table: ChkobeTable, playerId: string, drawn: number, options: DrawOptions = {}): DrawResult {
  const idx = table.players.findIndex((p) => p.id === playerId);
  if (idx === -1) return { ok: false, reason: 'player_not_found' };
  if (!Number.isInteger(drawn) || drawn < 0) return { ok: false, reason: 'bad_count' };
  const next = cloneTable(table);
  const player = next.players[idx]!;
  player.handCount += drawn;
  player.declaredCheck = false;
  applyDeckEffects(next, table, drawn, options);
  return { ok: true, table: next, events: [{ type: 'drew', playerId, count: drawn, absorbedPickup: false }] };
}

function applyDeckEffects(next: ChkobeTable, before: ChkobeTable, drawn: number, options: DrawOptions): void {
  if (options.reshuffled && next.discardPile.length > 1) next.discardPile = [next.discardPile[next.discardPile.length - 1]!];
  next.deckCount = options.deckCount ?? Math.max(0, before.deckCount - drawn);
}

// ── Check, and leaving ───────────────────────────────────────────────────────────────────────────

/** "Check!": only allowed with exactly one card left. */
export function declareCheck(table: ChkobeTable, playerId: string): CheckResult {
  const idx = table.players.findIndex((p) => p.id === playerId);
  if (idx === -1) return { ok: false, reason: 'player_not_found' };
  if (table.players[idx]!.handCount !== 1) return { ok: false, reason: 'needs_one_card' };
  const next = cloneTable(table);
  next.players[idx]!.declaredCheck = true;
  return { ok: true, table: next, events: [{ type: 'check_declared', playerId }] };
}

/**
 * A player leaves the game (AFK forfeit). They drop out of the seat order and out of their team. If it was their
 * turn, play passes to the next seat and any pickup they owed lapses. Returns the new table and the new groups.
 */
export function removePlayer(
  table: ChkobeTable,
  groups: string[][],
  playerId: string,
  rules: ChkobeRules = CHKOBE_RULES,
): { table: ChkobeTable; groups: string[][] } {
  const idx = table.players.findIndex((p) => p.id === playerId);
  if (idx === -1) return { table, groups };

  const next = cloneTable(table);
  const wasCurrent = idx === next.currentTurn;
  // Resolve the new current player by id, so wrap-around works in either turn direction.
  const nextId = next.players[wasCurrent ? dirOffset(next, rules, next.currentTurn, 1) : next.currentTurn]!.id;

  next.players.splice(idx, 1);
  const nextGroups = groups.map((team) => team.filter((id) => id !== playerId));
  if (next.players.length === 0) return { table: next, groups: nextGroups };

  next.currentTurn = next.players.findIndex((p) => p.id === nextId);
  if (wasCurrent) next.pendingPickup = null;
  return { table: next, groups: nextGroups };
}
