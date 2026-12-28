import { applyMove, applyRoll, initialState, removePlayer } from './engine';
import { resolveRules } from './rules';
import { RULES_VERSION } from './version';
import type { LudoColor, LudoRejection, LudoRules, LudoState } from './types';

/**
 * One thing that happened in a match, in the order it happened. The dice are the values the server rolled (public once rolled),
 * so replaying the actions needs no randomness. `remove` is a player leaving the game (an AFK forfeit).
 */
export type LudoAction =
  | { type: 'roll'; playerId: string; dice: number }
  | { type: 'move'; playerId: string; tokenId: string }
  | { type: 'remove'; playerId: string };

/** How the match started: who sat down, in seat order, with which colours, under which rules. */
export interface LudoMatchSetup {
  players: string[];
  colors?: LudoColor[];
  rules?: Partial<LudoRules>;
}

/**
 * What a finished match is recorded as (the server sends it to the tenant in the `game.ended` webhook, which keeps it).
 * `setup` is the match as it started (colours and the full rules filled in), `moves` every roll, move and removal in order,
 * `snapshot` the final state. Replaying `moves` from `setup` gives `snapshot` back; `buildMatchRecord` guarantees it.
 */
export interface LudoMatchRecord {
  setup: { players: string[]; colors: LudoColor[]; rules: LudoRules };
  moves: LudoAction[];
  snapshot: LudoState;
  rulesVersion: string;
}

export type LudoRecordRejection = LudoRejection | 'bad_action';

export type MatchRecordResult =
  | { ok: true; record: LudoMatchRecord }
  | { ok: false; reason: LudoRecordRejection; /** Index in `moves` of the first action that is not legal. */ at: number };

/**
 * The record of a played match, built by replaying its actions from the start. An action that is not legal at its point (a roll
 * out of turn, a move before a roll, a token that cannot move, an action after the game is over, a removal of someone who is not
 * in the game, anything that is not a roll, move or removal) gives `{ ok: false, reason, at }` instead of a record, `at` being
 * the index of the first such action. Throws for a setup `initialState` refuses (no players, a repeated id, too many players).
 */
export function buildMatchRecord(setup: LudoMatchSetup, moves: ReadonlyArray<LudoAction>): MatchRecordResult {
  const rules = resolveRules(setup.rules ?? {});
  let state = initialState(setup.players.slice(), setup.colors ? setup.colors.slice() : undefined, rules);
  const colors = state.players.map((p) => p.color);
  const kept: LudoAction[] = [];

  for (let i = 0; i < moves.length; i++) {
    const action = moves[i] as LudoAction | null | undefined;
    if (typeof action !== 'object' || action === null || typeof (action as { playerId?: unknown }).playerId !== 'string') {
      return { ok: false, reason: 'bad_action', at: i };
    }
    if (action.type === 'roll') {
      const r = applyRoll(state, { playerId: action.playerId, dice: action.dice }, rules);
      if (!r.ok) return { ok: false, reason: r.reason, at: i };
      state = r.state;
      kept.push({ type: 'roll', playerId: action.playerId, dice: action.dice });
    } else if (action.type === 'move') {
      const r = applyMove(state, { playerId: action.playerId, tokenId: action.tokenId }, rules);
      if (!r.ok) return { ok: false, reason: r.reason, at: i };
      state = r.state;
      kept.push({ type: 'move', playerId: action.playerId, tokenId: action.tokenId });
    } else if (action.type === 'remove') {
      if (state.gameOver) return { ok: false, reason: 'game_over', at: i };
      if (!state.players.some((p) => p.id === action.playerId)) return { ok: false, reason: 'bad_action', at: i };
      state = removePlayer(state, action.playerId);
      kept.push({ type: 'remove', playerId: action.playerId });
    } else {
      return { ok: false, reason: 'bad_action', at: i };
    }
  }
  return { ok: true, record: { setup: { players: setup.players.slice(), colors, rules }, moves: kept, snapshot: state, rulesVersion: RULES_VERSION } };
}
