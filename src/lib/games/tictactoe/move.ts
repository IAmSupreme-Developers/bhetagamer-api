/**
 * The one server-side step of a tic-tac-toe move, on plain stored data (no engine instance).
 * All rules come from @beta-gamer/tictactoe; this only translates between the room's
 * stored game data and the package, so it can be tested without sockets.
 */
import { applyMove, status } from '@beta-gamer/tictactoe';
import type { Cell, Mark } from '@beta-gamer/tictactoe';

export interface TttMoveOutcome {
  board: Cell[];
  currentPlayer: Mark;
  winner: Mark | null;
  winningLine: number[] | null;
  isDraw: boolean;
}

/** Returns the new game data fields, or null if the move is not legal (including after the game is over). */
export function playMove(board: Cell[], currentPlayer: Mark, position: number): TttMoveOutcome | null {
  const moved = applyMove({ board, turn: currentPlayer }, { cell: position });
  if (!moved.ok) return null;
  const s = status(moved.state);
  return {
    board: moved.state.board,
    currentPlayer: moved.state.turn,
    winner: s.over ? s.winner : null,
    winningLine: s.over ? s.winningLine : null,
    isDraw: s.over && s.reason === 'draw',
  };
}
