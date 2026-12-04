export { initialState, legalMoves, applyMove, status, isTttState, otherMark } from './game';
export { TicTacToe } from './tictactoe';
export { WINNING_LINES, BOARD_SIZE, FIRST_MARK, RULES } from './rules';
export { RULES_VERSION } from './version';
export type {
  Mark,
  Cell,
  TttState,
  TttMove,
  TttEvent,
  TttStatus,
  RejectReason,
  MoveResult,
} from './types';
