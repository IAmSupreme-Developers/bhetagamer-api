/**
 * dice.ts: the server's dice, including the bot bias.
 *
 * @beta-gamer/ludo never rolls a die (dice are an input, so the rules stay deterministic and testable);
 * the server owns the randomness. This file is the only place Ludo randomness lives.
 *
 * RNG order is part of the contract, so seeded and biased bot games stay reproducible:
 *   one Math.random() for the bias check, then the die (pickFavorableDice, or rollValue).
 * An invalid roll never reaches this file (actions.ts rejects it first, drawing nothing).
 */

import {
  FINISHED,
  RING_SIZE,
  isBlockedByOpponent,
  isEffectivelySafe,
  isPathBlocked,
  landingPosition,
} from '@beta-gamer/ludo';
import type { LudoPlayerState, LudoRules, LudoState } from '@beta-gamer/ludo';
import { BotBiasMap, favorableOutcomeProbability } from '../shared/bot-bias';

export function rollValue(): number {
  return Math.floor(Math.random() * 6) + 1;
}

/** The die for `playerId`'s roll: plain random, or (for bots only) nudged toward a favorable value. */
export function chooseDie(state: LudoState, playerId: string, rules: LudoRules, botBias: BotBiasMap): number {
  const favorable = Math.random() < favorableOutcomeProbability(botBias[playerId]);
  return favorable ? pickFavorableDice(state, state.players[state.currentTurn], rules) : rollValue();
}

/**
 * Evaluate all 6 possible dice values against the REAL current board
 * (this server has full state — every token's real position, unlike the
 * external bot, which only ever sees {id, position}) and pick whichever
 * is best for `player`. Never picks a value that would be wasted (no
 * movable token, or a 6 that would trigger the maxConsecutiveSixes
 * forfeit) — those aren't "favorable" by any definition, biasing toward
 * one would be self-defeating. Falls back to a plain random roll if
 * genuinely nothing is usable (rare — e.g. every token boxed in).
 */
function pickFavorableDice(s: LudoState, player: LudoPlayerState, rules: LudoRules): number {
  const scored: { d: number; score: number }[] = [];

  for (let d = 1; d <= 6; d++) {
    // A 6 that would be the maxConsecutiveSixes-th in a row forfeits the
    // WHOLE turn — the opposite of favorable, so it's never a candidate
    // regardless of what it would otherwise let move.
    if (d === 6 && s.consecutiveSixes + 1 >= rules.maxConsecutiveSixes) continue;
    const sixesSoFar = d === 6 ? s.consecutiveSixes + 1 : s.consecutiveSixes;

    let usable = false;
    let best   = 0;

    for (const token of player.tokens) {
      if (token.finished) continue;
      const dest = landingPosition(token, d, rules, sixesSoFar);
      if (dest === -2) continue;
      if (isBlockedByOpponent(dest, token.color, s.players, rules)) continue;
      if (isPathBlocked(token, dest, s.players, rules)) continue;

      let tokenScore = 0;
      if (token.position === -1) tokenScore += 400;   // exits base
      if (dest === FINISHED)     tokenScore += 300;   // finishes outright
      if (dest >= 0 && dest < RING_SIZE && !isEffectivelySafe(dest, player, rules)) {
        const captures = s.players.some(o => o.id !== player.id && o.tokens.some(t => !t.finished && t.position === dest));
        if (captures) tokenScore += 500;              // captures an opponent
      }

      if (!usable || tokenScore > best) best = tokenScore;
      usable = true;
    }

    if (!usable) continue; // this value would move nothing — never bias toward a wasted roll
    if (d === 6 && rules.sixGrantsExtraRoll) best += 100;
    best += d * 0.1; // tiny tie-break toward larger forward progress
    scored.push({ d, score: best });
  }

  if (scored.length === 0) return rollValue(); // nothing usable at all — nothing to bias toward
  const bestScore = Math.max(...scored.map(x => x.score));
  const bestDice  = scored.filter(x => x.score === bestScore).map(x => x.d);
  return bestDice[Math.floor(Math.random() * bestDice.length)];
}
