export { initialState, legalMoves, legalColumns, applyMove, drop, status, isC4State, otherDisc, buildMatchRecord } from './game';
export { cellIndex, cellRowCol, landingRow, mirrorColumn, mirrorIndex } from './board';
export { Connect4 } from './connect4';
export {
  DEFAULT_ROWS, DEFAULT_COLS, DEFAULT_WIN_LENGTH, MIN_WIN_LENGTH, MAX_DIMENSION, FIRST_DISC, RULES,
} from './rules';
export { RULES_VERSION } from './version';
export type {
  Disc,
  Cell,
  C4Config,
  C4State,
  C4Move,
  C4Event,
  C4Status,
  RejectReason,
  MoveResult,
  C4MatchRecord,
  MatchRecordResult,
} from './types';
