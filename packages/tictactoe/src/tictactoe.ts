import { applyMove, initialState, isTttState, legalMoves, status } from './game';
import type { Cell, Mark, MoveResult, TttMove, TttState, TttStatus } from './types';

/**
 * chess.js-style wrapper around the pure functions. The class is a convenience only:
 * never store it in game state or send it over a socket; use state() for that.
 */
export class TicTacToe {
  private current: TttState;

  constructor(state?: TttState) {
    if (state !== undefined && !isTttState(state)) throw new TypeError('Invalid tic-tac-toe state');
    this.current = state ? copy(state) : initialState();
  }

  /** Legal moves for the player to move. */
  moves(): TttMove[] {
    return legalMoves(this.current);
  }

  /** Play a move (a { cell } object or a bare cell number). Returns the result and updates the game on success. */
  move(move: TttMove | number): MoveResult {
    const result = applyMove(this.current, typeof move === 'number' ? { cell: move } : move);
    if (result.ok) this.current = result.state;
    return result;
  }

  turn(): Mark {
    return this.current.turn;
  }

  board(): Cell[] {
    return this.current.board.slice();
  }

  status(): TttStatus {
    return status(this.current);
  }

  isGameOver(): boolean {
    return status(this.current).over;
  }

  /** A plain-JSON copy of the state, safe to store or send. */
  state(): TttState {
    return copy(this.current);
  }

  load(state: TttState): void {
    if (!isTttState(state)) throw new TypeError('Invalid tic-tac-toe state');
    this.current = copy(state);
  }

  reset(): void {
    this.current = initialState();
  }
}

function copy(state: TttState): TttState {
  return { board: state.board.slice(), turn: state.turn };
}
