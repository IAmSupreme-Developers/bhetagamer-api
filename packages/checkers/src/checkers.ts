import { applyMove, initialState, isCkState, legalMoves, status } from './game';
import type { Cell, CkMove, CkState, CkStatus, MoveResult, Player } from './types';

/**
 * chess.js-style wrapper around the pure functions. The class is a convenience only:
 * never store it in game state or send it over a socket; use state() for that.
 *
 *   new Checkers()               the standard opening
 *   new Checkers(savedState)     rebuild from state() output
 */
export class Checkers {
  private current: CkState;

  constructor(state?: CkState) {
    if (state === undefined) {
      this.current = initialState();
    } else {
      if (!isCkState(state)) throw new TypeError('Invalid checkers state');
      this.current = copy(state);
    }
  }

  /** Legal moves for the side to move; pass a square to get only that piece's moves. */
  moves(from?: number): CkMove[] {
    return legalMoves(this.current, from);
  }

  /** Play a move (a CkMove). Returns the result and updates the game on success. */
  move(move: CkMove): MoveResult {
    const result = applyMove(this.current, move);
    if (result.ok) this.current = result.state;
    return result;
  }

  turn(): Player {
    return this.current.turn;
  }

  board(): Cell[] {
    return this.current.board.map((c) => (c ? { player: c.player, type: c.type } : null));
  }

  status(): CkStatus {
    return status(this.current);
  }

  isGameOver(): boolean {
    return status(this.current).over;
  }

  /** A plain-JSON copy of the state, safe to store or send. */
  state(): CkState {
    return copy(this.current);
  }

  load(state: CkState): void {
    if (!isCkState(state)) throw new TypeError('Invalid checkers state');
    this.current = copy(state);
  }

  reset(): void {
    this.current = initialState();
  }
}

function copy(state: CkState): CkState {
  return {
    board: state.board.map((c) => (c ? { player: c.player, type: c.type } : null)),
    turn: state.turn,
    halfmoveClock: state.halfmoveClock,
  };
}
