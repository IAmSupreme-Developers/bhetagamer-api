import { legalMoves } from './game';
import type { CkMove, CkState, LegacyMove, LegacyResult } from './types';

/**
 * Wire compatibility with apps built before moves had paths. The old move was { from, to, captures? } (captures left
 * out for a quiet move). New code should use CkMove; these two helpers exist so a server can accept and send both.
 */
export function toLegacyMove(move: CkMove): LegacyMove {
  const legacy: LegacyMove = { from: move.from, to: move.path[move.path.length - 1]! };
  if (move.captures.length > 0) legacy.captures = move.captures.slice();
  return legacy;
}

function sameSet(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (const x of a) if (b.indexOf(x) === -1) return false;
  return true;
}

/**
 * Turn an old { from, to, captures? } into the one legal move it means. The captures list is only used to choose
 * between legal moves (as a set, a missing list meaning none) and is never applied, so it cannot delete anything.
 * No match gives 'illegal_move'; two routes to the same square that the list cannot tell apart give 'ambiguous'.
 */
export function findLegacyMove(state: CkState, legacy: LegacyMove): LegacyResult {
  if (typeof legacy !== 'object' || legacy === null) return { ok: false, reason: 'illegal_move' };
  const { from, to } = legacy as Partial<LegacyMove>;
  const captures = (legacy as Partial<LegacyMove>).captures;
  if (typeof from !== 'number' || typeof to !== 'number') return { ok: false, reason: 'illegal_move' };
  if (captures !== undefined && !Array.isArray(captures)) return { ok: false, reason: 'illegal_move' };
  const wanted = captures ?? [];
  const found = legalMoves(state, from).filter(
    (m) => m.path[m.path.length - 1] === to && sameSet(m.captures, wanted),
  );
  if (found.length === 1) return { ok: true, move: found[0]! };
  return { ok: false, reason: found.length === 0 ? 'illegal_move' : 'ambiguous' };
}

/** The old server wording for how a game ended, so older apps keep seeing the strings they know. */
export const LEGACY_REASON_TEXT = Object.freeze({
  no_moves: 'No valid moves',
  no_pieces: 'All pieces captured',
  no_progress: 'Move limit reached',
} as const);
