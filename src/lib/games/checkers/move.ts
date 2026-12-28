/**
 * The server-side steps of a checkers move, on the plain data the room stores
 * ({ board, currentPlayer, halfmoveClock }). All rules come from @beta-gamer/checkers; this only translates
 * between the room's stored game data and the package, so it can be tested without sockets.
 *
 * Moves keep their old wire shape: apps send and receive `{ from, to, captures? }` (a chain is one move whose
 * `to` is the last square). A move that carries a `path` (the package's own shape) is accepted too. Either way
 * the move is matched against the legal moves and the legal move is what gets applied, so a client can never
 * choose what is captured.
 */
import { applyMove, findLegacyMove, isCkState, legalMoves, status, toLegacyMove, LEGACY_REASON_TEXT } from '@beta-gamer/checkers';
import type { Cell, CkMove, CkState, LegacyMove, Player } from '@beta-gamer/checkers';

/**
 * The move played for a player who ran out the AFK timeout when the match allows automatic moves: one of the legal moves (so a forced
 * capture is still forced), chosen from `ply` alone (the number of moves made so far) after putting them in a fixed order, so it is the same
 * every time for the same game. A plain move on purpose: it keeps the game going, it does not play for the player. Returns the move in the old
 * `{ from, to, captures? }` shape, or null when there is none (or the stored board is corrupt).
 */
export function autoMove(board: Cell[], currentPlayer: Player, halfmoveClock: number | undefined, ply: number): LegacyMove | null {
  const state = stateOf(board, currentPlayer, halfmoveClock);
  if (!state) return null;
  const moves = legalMoves(state).map(toLegacyMove);
  if (moves.length === 0) return null;
  moves.sort((a, b) => a.from - b.from || a.to - b.to || (a.captures?.length ?? 0) - (b.captures?.length ?? 0));
  return moves[(Math.imul((ply | 0) + 1, 2654435761) >>> 0) % moves.length]!;
}

export interface CheckersMoveOutcome {
  board: Cell[];
  currentPlayer: Player;
  /** Plies since the last capture or man move (the draw rule). */
  halfmoveClock: number;
  /** The move that was applied, in the old `{ from, to, captures? }` shape, for `game:move:made` and the move record. */
  move: LegacyMove;
  winner: Player | null;
  isDraw: boolean;
  /** The old wording for why the game ended ('No valid moves', 'All pieces captured', 'Move limit reached'), or null while it goes on. */
  reason: string | null;
}

/**
 * Rooms created before the clock existed have no halfmoveClock; they start counting from 0.
 * A corrupt stored board gives null, so callers refuse instead of crashing.
 */
function stateOf(board: Cell[], currentPlayer: Player, halfmoveClock: number | undefined): CkState | null {
  const state = { board, turn: currentPlayer, halfmoveClock: halfmoveClock ?? 0 };
  return isCkState(state) ? state : null;
}

/** The moves of the piece on `position`, in the old shape (what game:valid_moves has always sent). */
export function validMovesFor(board: Cell[], currentPlayer: Player, halfmoveClock: number | undefined, position: number): LegacyMove[] {
  const state = stateOf(board, currentPlayer, halfmoveClock);
  if (!state || typeof position !== 'number') return [];
  return legalMoves(state, position).map(toLegacyMove);
}

function hasPath(move: unknown): move is CkMove {
  return typeof move === 'object' && move !== null && Array.isArray((move as { path?: unknown }).path);
}

/**
 * Returns the new game data fields, or null if the move is not legal: not a legal move in this position (including a
 * capture list the client made up), a corrupt stored board, or a game that is already over.
 */
export function playMove(board: Cell[], currentPlayer: Player, halfmoveClock: number | undefined, move: unknown): CheckersMoveOutcome | null {
  const state = stateOf(board, currentPlayer, halfmoveClock);
  if (!state) return null;

  let wanted: CkMove;
  if (hasPath(move)) {
    wanted = move;
  } else {
    const found = findLegacyMove(state, move as LegacyMove);
    if (!found.ok) return null;
    wanted = found.move;
  }

  const moved = applyMove(state, wanted);
  if (!moved.ok) return null;

  const s = status(moved.state);
  return {
    board: moved.state.board,
    currentPlayer: moved.state.turn,
    halfmoveClock: moved.state.halfmoveClock,
    // applyMove only succeeds when `wanted` equals a legal move, so these fields are the legal move's own.
    move: toLegacyMove({ from: wanted.from, path: wanted.path, captures: wanted.captures ?? [] }),
    winner: s.over ? s.winner : null,
    isDraw: s.over && s.winner === null,
    reason: s.over ? LEGACY_REASON_TEXT[s.reason] : null,
  };
}
