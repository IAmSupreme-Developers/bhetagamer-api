// Public surface of @beta-gamer/ludo. Export only what is documented.
export { BASE, RING_SIZE, STRETCH_START, STRETCH_LEN, FINISHED, GRID_SIZE, LUDO_COLORS, COLOR_START } from './constants';
export type {
  LudoColor, LudoToken, LudoPlayerState, LudoState, LudoRules, LudoTimings, LudoWireRules,
  LudoRoll, LudoMove, LudoLegacyEvent, LudoEvent, LudoRejection, Applied, LudoWireState, LudoStatus,
} from './types';
export {
  LUDO_RULES, LUDO_RULES_CLASSIC, LUDO_RULES_FAST, LUDO_TIMINGS, LUDO_TIMINGS_FAST,
  resolveRules, toWireRules, RULES,
} from './rules';
export { toAbsolute, toLocal, startCell, isSafeSquare } from './board';
export { LAYOUT_15, cellFor, ringCell } from './layout';
export type { Cell } from './layout';
export {
  landingPosition, stackSize, isEffectivelySafe, isBlockedByOpponent, isPathBlocked, previewMove, legalTokenMoves,
} from './movement';
export type { MovePreview } from './movement';
export { initialState, applyRoll, applyMove, removePlayer, status } from './engine';
export { toWire, fromWire, LEGACY_ERROR_TEXT } from './wire';
export { buildMatchRecord } from './record';
export type { LudoAction, LudoMatchSetup, LudoMatchRecord, LudoRecordRejection, MatchRecordResult } from './record';
export { Ludo } from './ludo';
export type { LudoInit } from './ludo';
export { RULES_VERSION } from './version';
