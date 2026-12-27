import { applyMove, initialState } from './game';
import { findLegacyMove } from './wire';
import { RULES_VERSION } from './version';
import type { CkMove, LegacyMove, MatchRecordResult } from './types';

function hasPath(move: unknown): move is CkMove {
  return typeof move === 'object' && move !== null && Array.isArray((move as { path?: unknown }).path);
}

/**
 * The record of a played match, built by replaying its turns from the standard opening. Each move may be in the package's
 * own shape (`{ from, path, captures }`) or the old one (`{ from, to, captures? }`, what the server has always stored): an old
 * move is matched against the legal moves first, exactly as the server does when a client sends one. A turn that is not legal
 * at its point gives `{ ok: false, reason, at }` instead of a record, `at` being the index of the first such turn.
 *
 * Routes that end on the same square and take the same pieces leave the same position, so an old-shape move that fits two of
 * them is read as the first, and the snapshot is the same either way.
 */
export function buildMatchRecord(moves: ReadonlyArray<CkMove | LegacyMove>): MatchRecordResult {
  let state = initialState();
  const resolved: CkMove[] = [];
  for (let i = 0; i < moves.length; i++) {
    const given = moves[i]!;
    let move: CkMove;
    if (hasPath(given)) {
      move = given;
    } else {
      const found = findLegacyMove(state, given as LegacyMove);
      if (!found.ok) return { ok: false, reason: found.reason, at: i };
      move = found.move;
    }
    const result = applyMove(state, move);
    if (!result.ok) return { ok: false, reason: result.reason, at: i };
    resolved.push({ from: move.from, path: move.path.slice(), captures: move.captures.slice() });
    state = result.state;
  }
  return { ok: true, record: { moves: resolved, snapshot: state, rulesVersion: RULES_VERSION } };
}
