import { applyDraw, applyPenalty, applyPlay, declareCheck, removePlayer } from './game';
import { CHKOBE_RULES } from './rules';
import type { ChkobeRules } from './rules';
import { RULES_VERSION } from './version';
import type { Card, ChkobeTable, DrawRejectReason, PlayRejectReason, Suit } from './types';

/**
 * One thing that happened at the table, in the order it happened, using only what everybody there could see: a card played,
 * how many cards a player drew and how big the deck was afterwards, a "check" call, a player leaving. No hand and no deck is
 * ever in it, so a record can be shown to anyone once the match is over (and the cards a player drew stay their secret).
 */
export type ChkobeAction =
  | { type: 'play'; playerId: string; card: Card; declaredSuit?: Suit }
  | { type: 'draw'; playerId: string; count: number; reshuffled: boolean; deckCount: number }
  | { type: 'penalty'; playerId: string; count: number; reshuffled: boolean; deckCount: number }
  | { type: 'check'; playerId: string }
  | { type: 'remove'; playerId: string };

/** How the match started: the public table right after the deal, the teams, and the rules (the shipped ones when left out). */
export interface ChkobeMatchSetup {
  table: ChkobeTable;
  groups?: string[][];
  rules?: ChkobeRules;
}

/**
 * What a finished match is recorded as (the server sends it to the tenant in the `game.ended` webhook, which keeps it).
 * `setup` is the match as it started, `moves` everything that happened at the table in order, `snapshot` the public table
 * (and teams) at the end. Replaying `moves` from `setup` gives `snapshot` back; `buildMatchRecord` guarantees it.
 */
export interface ChkobeMatchRecord {
  setup: { table: ChkobeTable; groups: string[][]; rules: ChkobeRules };
  moves: ChkobeAction[];
  snapshot: { table: ChkobeTable; groups: string[][] };
  rulesVersion: string;
}

export type ChkobeRecordRejection = PlayRejectReason | DrawRejectReason | 'needs_one_card' | 'bad_action';

export type MatchRecordResult =
  | { ok: true; record: ChkobeMatchRecord }
  | { ok: false; reason: ChkobeRecordRejection; /** Index in `moves` of the first action that is not legal. */ at: number };

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/**
 * The record of a played match, built by replaying its actions from the start with the table rules. An action that is not legal
 * at its point (out of turn, a card that does not fit, anything after the game is over, a "check" with more than one card, a
 * player who is not at the table, anything that is not a play, draw, penalty, check or removal) gives `{ ok: false, reason, at }`
 * instead of a record, `at` being the index of the first such action.
 *
 * The one rule set a record cannot be built for is `weighted_score`: its winner depends on every hand, which a record never has,
 * so a play that could end such a game answers `hands_required`.
 */
export function buildMatchRecord(setup: ChkobeMatchSetup, moves: ReadonlyArray<ChkobeAction>): MatchRecordResult {
  const rules = setup.rules ?? CHKOBE_RULES;
  let table = clone(setup.table);
  let groups = clone(setup.groups ?? table.players.map((p) => [p.id]));
  const start = { table: clone(table), groups: clone(groups), rules: clone(rules) };
  const kept: ChkobeAction[] = [];

  for (let i = 0; i < moves.length; i++) {
    const a = moves[i] as ChkobeAction | null | undefined;
    if (typeof a !== 'object' || a === null || typeof (a as { playerId?: unknown }).playerId !== 'string') {
      return { ok: false, reason: 'bad_action', at: i };
    }
    if (a.type === 'play') {
      const r = applyPlay(table, { playerId: a.playerId, card: a.card, declaredSuit: a.declaredSuit }, rules, { groups });
      if (!r.ok) return { ok: false, reason: r.reason, at: i };
      table = r.table;
      kept.push(clone(a));
    } else if (a.type === 'draw' || a.type === 'penalty') {
      if (table.gameOver) return { ok: false, reason: 'game_over', at: i };
      const options = { reshuffled: a.reshuffled, deckCount: a.deckCount };
      const r = a.type === 'draw'
        ? applyDraw(table, a.playerId, a.count, rules, options)
        : applyPenalty(table, a.playerId, a.count, options);
      if (!r.ok) return { ok: false, reason: r.reason, at: i };
      table = r.table;
      kept.push(clone(a));
    } else if (a.type === 'check') {
      if (table.gameOver) return { ok: false, reason: 'game_over', at: i };
      const r = declareCheck(table, a.playerId);
      if (!r.ok) return { ok: false, reason: r.reason, at: i };
      table = r.table;
      kept.push({ type: 'check', playerId: a.playerId });
    } else if (a.type === 'remove') {
      if (table.gameOver) return { ok: false, reason: 'game_over', at: i };
      if (!table.players.some((p) => p.id === a.playerId)) return { ok: false, reason: 'bad_action', at: i };
      const out = removePlayer(table, groups, a.playerId, rules);
      table = out.table;
      groups = out.groups;
      kept.push({ type: 'remove', playerId: a.playerId });
    } else {
      return { ok: false, reason: 'bad_action', at: i };
    }
  }
  return { ok: true, record: { setup: start, moves: kept, snapshot: { table, groups }, rulesVersion: RULES_VERSION } };
}
