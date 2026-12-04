import { applyMove, applyRoll, cloneState, initialState, status } from './engine';
import { legalTokenMoves } from './movement';
import { LUDO_RULES, resolveRules } from './rules';
import { fromWire } from './wire';
import type { Applied, LudoColor, LudoMove, LudoRoll, LudoRules, LudoState, LudoStatus } from './types';

export type LudoInit =
  | { playerIds: string[]; colors?: LudoColor[]; rules?: Partial<LudoRules> }
  | { state: LudoState; rules?: Partial<LudoRules> };

/**
 * A thin, chess.js-style wrapper around the pure functions. It holds a state
 * and a ruleset, nothing else. Never store it in game state, never serialize
 * it, never send it over the wire: keep and send `state()` (plain JSON).
 * Dice are an input: `roll({ playerId, dice })`; the class never rolls.
 */
export class Ludo {
  private s: LudoState;
  private r: LudoRules;

  constructor(init: LudoInit) {
    this.r = init.rules ? resolveRules(init.rules) : resolveRules(LUDO_RULES);
    if ('state' in init) {
      this.s = Ludo.validated(init.state);
    } else {
      this.s = initialState(init.playerIds, init.colors, this.r);
    }
  }

  private static validated(state: unknown): LudoState {
    const parsed = fromWire(state);
    if (!parsed.ok) throw new RangeError(`Invalid Ludo state: ${parsed.reason}`);
    return parsed.state;
  }

  /** Apply a roll. On success the class state advances; on failure nothing changes. */
  roll(roll: LudoRoll): Applied {
    const a = applyRoll(this.s, roll, this.r);
    if (a.ok) this.s = a.state;
    return a;
  }

  /** Move a token with the pending die. On success the class state advances. */
  move(move: LudoMove): Applied {
    const a = applyMove(this.s, move, this.r);
    if (a.ok) this.s = a.state;
    return a;
  }

  /** Token ids the current player may move with the pending die (empty when none). */
  legalMoves(): string[] {
    return legalTokenMoves(this.s, this.r);
  }

  /** A copy of the canonical state (plain JSON). */
  state(): LudoState {
    return cloneState(this.s);
  }

  status(): LudoStatus {
    return status(this.s);
  }

  /** Replace the state. Throws RangeError if it is not a valid Ludo state. */
  load(state: LudoState): void {
    this.s = Ludo.validated(state);
  }

  /** Id of the player whose turn it is. */
  turn(): string {
    return this.s.players[this.s.currentTurn].id;
  }

  isGameOver(): boolean {
    return this.s.gameOver;
  }
}
