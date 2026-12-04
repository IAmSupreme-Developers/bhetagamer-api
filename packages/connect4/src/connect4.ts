import { applyMove, initialState, isC4State, legalColumns, legalMoves, status } from './game';
import type { C4Config, C4Move, C4State, C4Status, Cell, Disc, MoveResult } from './types';

/**
 * chess.js-style wrapper around the pure functions. The class is a convenience only:
 * never store it in game state or send it over a socket; use state() for that.
 *
 *   new Connect4()                       standard 6 x 7 board
 *   new Connect4({ rows: 5, cols: 5 })   a variant (see C4Config)
 *   new Connect4(savedState)             rebuild from state() output
 */
export class Connect4 {
  private current: C4State;

  constructor(stateOrConfig?: C4State | C4Config) {
    if (stateOrConfig !== undefined && typeof stateOrConfig === 'object' && stateOrConfig !== null && 'board' in stateOrConfig) {
      if (!isC4State(stateOrConfig)) throw new TypeError('Invalid Connect 4 state');
      this.current = copy(stateOrConfig);
    } else {
      this.current = initialState(stateOrConfig as C4Config | undefined);
    }
  }

  /** Legal moves for the player to move. */
  moves(): C4Move[] {
    return legalMoves(this.current);
  }

  /** Columns that can still take a disc. */
  columns(): number[] {
    return legalColumns(this.current);
  }

  /** Drop a disc (a { column } object or a bare column number). Returns the result and updates the game on success. */
  move(move: C4Move | number): MoveResult {
    const result = applyMove(this.current, typeof move === 'number' ? { column: move } : move);
    if (result.ok) this.current = result.state;
    return result;
  }

  turn(): Disc {
    return this.current.turn;
  }

  rows(): number {
    return this.current.rows;
  }

  cols(): number {
    return this.current.cols;
  }

  winLength(): number {
    return this.current.winLength;
  }

  board(): Cell[] {
    return this.current.board.slice();
  }

  status(): C4Status {
    return status(this.current);
  }

  isGameOver(): boolean {
    return status(this.current).over;
  }

  /** A plain-JSON copy of the state, safe to store or send. */
  state(): C4State {
    return copy(this.current);
  }

  load(state: C4State): void {
    if (!isC4State(state)) throw new TypeError('Invalid Connect 4 state');
    this.current = copy(state);
  }

  /** Back to an empty board of the same size and win length. */
  reset(): void {
    const { rows, cols, winLength } = this.current;
    this.current = initialState({ rows, cols, winLength });
  }
}

function copy(state: C4State): C4State {
  return { rows: state.rows, cols: state.cols, winLength: state.winLength, board: state.board.slice(), turn: state.turn };
}
