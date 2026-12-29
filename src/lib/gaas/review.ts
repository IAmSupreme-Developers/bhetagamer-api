/**
 * Game review on request. A tenant sends a finished game (chess, ludo, connect four, checkers, tic-tac-toe, pool, archery or chkobe) (the match record from its `game.ended` webhook, a plain list of moves, or a
 * PGN) and gets back the review: every move rated, each player's accuracy, grade and performance rating, and the match details. Nothing is
 * stored here and no event is sent; anyone can ask again for any game, old or new, by sending it again.
 *
 * The work is done by the bots service, whose address is BOTS_SERVICE_URL (for example http://localhost:4100): Stockfish and the rating maths
 * of @beta-gamer/chess for chess, imaginary games played on the real rules of @beta-gamer/ludo for ludo. Unset means reviews are off (the
 * endpoints answer 503).
 */
import { Chess } from 'chess.js';
import { buildMatchRecord } from '@beta-gamer/chess';
import type { ChessAction, ChessMatchRecord } from '@beta-gamer/chess';
import { buildMatchRecord as buildLudoRecord } from '@beta-gamer/ludo';
import type { LudoAction, LudoMatchRecord, LudoMatchSetup } from '@beta-gamer/ludo';
import { buildMatchRecord as buildConnect4Record } from '@beta-gamer/connect4';
import type { C4Config } from '@beta-gamer/connect4';
import { buildMatchRecord as buildCheckersRecord } from '@beta-gamer/checkers';
import type { CkMove, LegacyMove } from '@beta-gamer/checkers';
import { buildMatchRecord as buildTictactoeRecord } from '@beta-gamer/tictactoe';
import { buildMatchRecord as buildPoolRecord } from '@beta-gamer/pool';
import type { PoolAction, PoolConfig } from '@beta-gamer/pool';
import { buildMatchRecord as buildArcheryRecord } from '@beta-gamer/archery';
import type { ArcheryAction, ArcheryMatchRecord } from '@beta-gamer/archery';
import { buildMatchRecord as buildChkobeRecord, revealFor, verifyReveal } from '@beta-gamer/chkobe';
import type { ChkobeAction, ChkobeMatchSetup, ChkobeReveal } from '@beta-gamer/chkobe';

export const REVIEW_TIMEOUT_MS = 120_000;
/** A ludo review plays thousands of imaginary games, so it is given longer. */
export const LUDO_REVIEW_TIMEOUT_MS = 300_000;
/** The longest game accepted, in plies (the bots service has the same limit). */
export const MAX_REVIEW_PLIES = 400;
/** The biggest request body parsed for a review, in characters of PGN. */
export const MAX_PGN_CHARS = 20_000;

const RESULT_TOKENS = /^(1-0|0-1|1\/2-1\/2|\*)$/;

export function reviewServiceUrl(env: Record<string, string | undefined> = process.env): string | null {
  const raw = env.BOTS_SERVICE_URL?.trim();
  return raw ? raw.replace(/\/+$/, '') : null;
}

/** A SAN list from loose input: strings only, with move numbers and result marks dropped. */
export function sanMovesOf(moves: ReadonlyArray<unknown>): string[] {
  return moves
    .filter((m): m is string => typeof m === 'string')
    .map((m) => m.trim())
    .filter((m) => m && !/^\d+\.+$/.test(m) && !RESULT_TOKENS.test(m));
}

export type ReviewPayload = { moves: string[] } | { record: ChessMatchRecord };
export type ParsedInput = { ok: true; payload: ReviewPayload; depth?: number } | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Reads what a tenant sent. Order of preference: `record` (a chess match record: it is replayed and checked here, so the result and times
 * in the review are never taken on trust), then `moves` (SAN list), then `pgn`. `depth` is optional (the bots service bounds it).
 */
export function parseReviewInput(body: unknown): ParsedInput {
  if (!isObj(body)) return { ok: false, error: 'Send { record }, { moves: [SAN...] } or { pgn }' };
  const depth = typeof body.depth === 'number' && Number.isFinite(body.depth) ? body.depth : undefined;
  const withDepth = (payload: ReviewPayload): ParsedInput => (depth === undefined ? { ok: true, payload } : { ok: true, payload, depth });

  if (body.record !== undefined) {
    const rec = body.record;
    if (!isObj(rec) || !Array.isArray(rec.moves)) return { ok: false, error: 'record.moves must be the list of actions from the match record' };
    if (rec.moves.length > MAX_REVIEW_PLIES * 3) return { ok: false, error: 'record is too long' };
    const built = buildMatchRecord(isObj(rec.setup) ? { config: rec.setup.config } : undefined, rec.moves as ChessAction[]);
    if (!built.ok) return { ok: false, error: `record is not a legal chess match (${built.reason} at action ${built.at})` };
    return withDepth({ record: built.record });
  }
  if (body.moves !== undefined) {
    if (!Array.isArray(body.moves)) return { ok: false, error: 'moves must be a list of SAN strings' };
    const moves = sanMovesOf(body.moves);
    if (moves.length === 0) return { ok: false, error: 'moves is empty' };
    if (moves.length > MAX_REVIEW_PLIES) return { ok: false, error: `a game over ${MAX_REVIEW_PLIES} plies is not reviewed` };
    return withDepth({ moves });
  }
  if (body.pgn !== undefined) {
    if (typeof body.pgn !== 'string' || body.pgn.length > MAX_PGN_CHARS) return { ok: false, error: 'pgn must be text' };
    try {
      const g = new Chess();
      g.loadPgn(body.pgn);
      const moves = g.history();
      if (moves.length === 0) return { ok: false, error: 'pgn has no moves' };
      if (moves.length > MAX_REVIEW_PLIES) return { ok: false, error: `a game over ${MAX_REVIEW_PLIES} plies is not reviewed` };
      return withDepth({ moves });
    } catch {
      return { ok: false, error: 'pgn could not be read' };
    }
  }
  return { ok: false, error: 'Send { record }, { moves: [SAN...] } or { pgn }' };
}

export type ReviewOutcome = { status: number; body: unknown };

/** Sends a payload to one of the bots service's review endpoints and maps its answer to an HTTP status and body for the tenant. Never throws. */
async function callService(
  path: string,
  payload: unknown,
  opts: { url?: string | null; fetchFn?: typeof fetch; timeoutMs?: number },
): Promise<ReviewOutcome> {
  const url = opts.url === undefined ? reviewServiceUrl() : opts.url;
  if (!url) return { status: 503, body: { error: 'reviews_not_enabled' } };
  const fetchFn = opts.fetchFn ?? fetch;
  try {
    const res = await fetchFn(`${url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(opts.timeoutMs ?? REVIEW_TIMEOUT_MS),
    });
    const data = (await res.json().catch(() => null)) as { reason?: string } | null;
    if (res.ok) return data && typeof data === 'object' ? { status: 200, body: data } : { status: 502, body: { error: 'bad_response' } };
    if (res.status === 429) return { status: 429, body: { error: 'busy', retry: true } };
    if (res.status === 422) return { status: 422, body: { error: data?.reason ?? 'not_reviewable' } };
    return { status: 502, body: { error: data?.reason ?? 'service_error' } };
  } catch (err) {
    return (err as Error)?.name === 'TimeoutError' ? { status: 504, body: { error: 'timeout' } } : { status: 502, body: { error: 'unreachable' } };
  }
}

/** Reviews a chess game: parses what the tenant sent, then asks the bots service. */
export async function runReview(
  body: unknown,
  opts: { url?: string | null; fetchFn?: typeof fetch; timeoutMs?: number } = {},
): Promise<ReviewOutcome> {
  const parsed = parseReviewInput(body);
  if (!parsed.ok) return { status: 400, body: { error: parsed.error } };
  return callService('/analysis/chess', { ...parsed.payload, ...(parsed.depth !== undefined ? { depth: parsed.depth } : {}) }, opts);
}

// ─── ludo ────────────────────────────────────────────────────────────────────

/** The most actions (rolls, moves, removals) of a ludo game that is reviewed (the bots service has the same limit). */
export const MAX_LUDO_ACTIONS = 3000;
export const MIN_ROLLOUTS = 16;
export const MAX_ROLLOUTS = 300;

export type LudoParsedInput = { ok: true; record: LudoMatchRecord; rollouts?: number } | { ok: false; error: string };

/**
 * Reads what a tenant sent for a ludo review: `record` (the match record from `game.ended`) or `setup` + `moves`. The game is replayed here
 * with @beta-gamer/ludo, so an illegal game is refused before any work is queued and the service only ever receives a checked record.
 * `rollouts` (16 to 300) is optional: more is steadier and slower.
 */
export function parseLudoReviewInput(body: unknown): LudoParsedInput {
  if (!isObj(body)) return { ok: false, error: 'Send { record } or { setup, moves }' };
  const src = body.record !== undefined ? body.record : body.setup !== undefined || body.moves !== undefined ? { setup: body.setup, moves: body.moves } : undefined;
  if (!isObj(src) || !isObj(src.setup) || !Array.isArray(src.moves)) return { ok: false, error: 'Send { record } or { setup: { players }, moves: [...] }' };
  if (src.moves.length > MAX_LUDO_ACTIONS) return { ok: false, error: `a game over ${MAX_LUDO_ACTIONS} actions is not reviewed` };
  if (src.moves.length === 0) return { ok: false, error: 'moves is empty' };
  if (!Array.isArray(src.setup.players) || src.setup.players.some((p) => typeof p !== 'string')) return { ok: false, error: 'setup.players must be a list of player ids' };
  let built;
  try {
    built = buildLudoRecord(src.setup as unknown as LudoMatchSetup, src.moves as LudoAction[]);
  } catch {
    return { ok: false, error: 'setup is not a valid ludo match' };
  }
  if (!built.ok) return { ok: false, error: `record is not a legal ludo match (${built.reason} at action ${built.at})` };
  const out: LudoParsedInput = { ok: true, record: built.record };
  if (typeof body.rollouts === 'number' && Number.isFinite(body.rollouts)) out.rollouts = Math.min(MAX_ROLLOUTS, Math.max(MIN_ROLLOUTS, Math.round(body.rollouts)));
  return out;
}

/** Reviews a ludo game: parses what the tenant sent, then asks the bots service. */
export async function runLudoReview(
  body: unknown,
  opts: { url?: string | null; fetchFn?: typeof fetch; timeoutMs?: number } = {},
): Promise<ReviewOutcome> {
  const parsed = parseLudoReviewInput(body);
  if (!parsed.ok) return { status: 400, body: { error: parsed.error } };
  return callService('/analysis/ludo', { record: parsed.record, ...(parsed.rollouts !== undefined ? { rollouts: parsed.rollouts } : {}) }, { timeoutMs: LUDO_REVIEW_TIMEOUT_MS, ...opts });
}

// ─── connect four ────────────────────────────────────────────────────────────

/** The most moves of a connect-four game that is reviewed (the bots service has the same limit). */
export const MAX_CONNECT4_MOVES = 400;
export const MIN_NODE_BUDGET = 20_000;
export const MAX_NODE_BUDGET = 5_000_000;
/** A connect-four review solves positions exactly, so it is given longer than a chess one. */
export const CONNECT4_REVIEW_TIMEOUT_MS = 300_000;

export type Connect4ParsedInput = { ok: true; record: { moves: number[]; snapshot: { rows: number; cols: number; winLength: number } }; nodeBudget?: number } | { ok: false; error: string };

/**
 * Reads what a tenant sent for a connect-four review: `moves` (the columns dropped into, Red first) with an optional `config`
 * { rows, cols, winLength } (standard 6 x 7, four in a row when left out), or `record` (the match record from `game.ended`, whose own snapshot
 * gives the board). The game is replayed here with @beta-gamer/connect4, so an illegal game is refused before any work is queued.
 * `nodeBudget` (20 000 to 5 000 000) is optional: a bigger one makes more of the early moves exact, and is slower.
 */
export function parseConnect4ReviewInput(body: unknown): Connect4ParsedInput {
  if (!isObj(body)) return { ok: false, error: 'Send { record } or { moves: [column...] }' };
  const rec = body.record !== undefined ? body.record : body.moves !== undefined ? { moves: body.moves, snapshot: body.config } : undefined;
  if (!isObj(rec) || !Array.isArray(rec.moves)) return { ok: false, error: 'Send { record } or { moves: [column...] }' };
  if (rec.moves.length > MAX_CONNECT4_MOVES) return { ok: false, error: `a game over ${MAX_CONNECT4_MOVES} moves is not reviewed` };
  if (rec.moves.length === 0) return { ok: false, error: 'moves is empty' };
  if (rec.moves.some((m) => typeof m !== 'number' || !Number.isInteger(m))) return { ok: false, error: 'moves must be whole column numbers' };
  const board = isObj(rec.snapshot) ? rec.snapshot : {};
  const config: C4Config = {};
  for (const k of ['rows', 'cols', 'winLength'] as const) if (typeof board[k] === 'number') config[k] = board[k] as number;
  let built;
  try {
    built = buildConnect4Record(rec.moves as number[], config);
  } catch {
    return { ok: false, error: 'config is not a valid board' };
  }
  if (!built.ok) return { ok: false, error: `record is not a legal connect-four game (${built.reason} at move ${built.at})` };
  const snap = built.record.snapshot;
  const out: Connect4ParsedInput = { ok: true, record: { moves: built.record.moves, snapshot: { rows: snap.rows, cols: snap.cols, winLength: snap.winLength } } };
  if (typeof body.nodeBudget === 'number' && Number.isFinite(body.nodeBudget)) out.nodeBudget = Math.min(MAX_NODE_BUDGET, Math.max(MIN_NODE_BUDGET, Math.round(body.nodeBudget)));
  return out;
}

/** Reviews a connect-four game: parses what the tenant sent, then asks the bots service. */
export async function runConnect4Review(
  body: unknown,
  opts: { url?: string | null; fetchFn?: typeof fetch; timeoutMs?: number } = {},
): Promise<ReviewOutcome> {
  const parsed = parseConnect4ReviewInput(body);
  if (!parsed.ok) return { status: 400, body: { error: parsed.error } };
  return callService('/analysis/connect4', { record: parsed.record, ...(parsed.nodeBudget !== undefined ? { nodeBudget: parsed.nodeBudget } : {}) }, { timeoutMs: CONNECT4_REVIEW_TIMEOUT_MS, ...opts });
}

// ─── checkers ────────────────────────────────────────────────────────────────

/** The most turns of a checkers game that is reviewed (the bots service has the same limit). */
export const MAX_CHECKERS_MOVES = 400;
export const MIN_CHECKERS_DEPTH = 2;
export const MAX_CHECKERS_DEPTH = 9;
/** A checkers review searches every position of the game, so it is given longer than a chess one. */
export const CHECKERS_REVIEW_TIMEOUT_MS = 300_000;

export type CheckersParsedInput = { ok: true; record: { moves: CkMove[] }; depth?: number } | { ok: false; error: string };

/**
 * Reads what a tenant sent for a checkers review: `moves` (the turns played, Red first, each as { from, path, captures } or the old { from, to, captures? }),
 * or `record` (the match record from `game.ended`). The game is replayed here with @beta-gamer/checkers, so an illegal game is refused before any work is queued,
 * and the service gets the turns in the package's own shape. `depth` (2 to 9 plies of look-ahead) is optional: deeper is slower.
 */
export function parseCheckersReviewInput(body: unknown): CheckersParsedInput {
  if (!isObj(body)) return { ok: false, error: 'Send { record } or { moves: [...] }' };
  const rec = body.record !== undefined ? body.record : body.moves !== undefined ? { moves: body.moves } : undefined;
  if (!isObj(rec) || !Array.isArray(rec.moves)) return { ok: false, error: 'Send { record } or { moves: [...] }' };
  if (rec.moves.length > MAX_CHECKERS_MOVES) return { ok: false, error: `a game over ${MAX_CHECKERS_MOVES} moves is not reviewed` };
  if (rec.moves.length === 0) return { ok: false, error: 'moves is empty' };
  if (rec.moves.some((m) => !isObj(m))) return { ok: false, error: 'each move must be an object' };
  let built;
  try {
    built = buildCheckersRecord(rec.moves as Array<CkMove | LegacyMove>);
  } catch {
    return { ok: false, error: 'record is not a legal checkers game' };
  }
  if (!built.ok) return { ok: false, error: `record is not a legal checkers game (${built.reason} at move ${built.at})` };
  const out: CheckersParsedInput = { ok: true, record: { moves: built.record.moves } };
  if (typeof body.depth === 'number' && Number.isFinite(body.depth)) out.depth = Math.min(MAX_CHECKERS_DEPTH, Math.max(MIN_CHECKERS_DEPTH, Math.round(body.depth)));
  return out;
}

/** Reviews a checkers game: parses what the tenant sent, then asks the bots service. */
export async function runCheckersReview(
  body: unknown,
  opts: { url?: string | null; fetchFn?: typeof fetch; timeoutMs?: number } = {},
): Promise<ReviewOutcome> {
  const parsed = parseCheckersReviewInput(body);
  if (!parsed.ok) return { status: 400, body: { error: parsed.error } };
  return callService('/analysis/checkers', { record: parsed.record, ...(parsed.depth !== undefined ? { depth: parsed.depth } : {}) }, { timeoutMs: CHECKERS_REVIEW_TIMEOUT_MS, ...opts });
}

// ─── tic-tac-toe ─────────────────────────────────────────────────────────────

/** A tic-tac-toe game has at most nine moves. */
export const MAX_TICTACTOE_MOVES = 9;

export type TictactoeParsedInput = { ok: true; record: { moves: number[] } } | { ok: false; error: string };

/**
 * Reads what a tenant sent for a tic-tac-toe review: `moves` (the cells marked, 0 to 8, X first) or `record` (the match record from `game.ended`; only its
 * moves are read). The game is replayed here with @beta-gamer/tictactoe, so an illegal game is refused before the service is asked.
 */
export function parseTictactoeReviewInput(body: unknown): TictactoeParsedInput {
  if (!isObj(body)) return { ok: false, error: 'Send { record } or { moves: [cell...] }' };
  const rec = body.record !== undefined ? body.record : body.moves !== undefined ? { moves: body.moves } : undefined;
  if (!isObj(rec) || !Array.isArray(rec.moves)) return { ok: false, error: 'Send { record } or { moves: [cell...] }' };
  if (rec.moves.length > MAX_TICTACTOE_MOVES) return { ok: false, error: `a tic-tac-toe game has at most ${MAX_TICTACTOE_MOVES} moves` };
  if (rec.moves.length === 0) return { ok: false, error: 'moves is empty' };
  if (rec.moves.some((m) => typeof m !== 'number' || !Number.isInteger(m))) return { ok: false, error: 'moves must be whole cell numbers' };
  const built = buildTictactoeRecord(rec.moves as number[]);
  if (!built.ok) return { ok: false, error: `record is not a legal tic-tac-toe game (${built.reason} at move ${built.at})` };
  return { ok: true, record: { moves: built.record.moves } };
}

/** Reviews a tic-tac-toe game: parses what the tenant sent, then asks the bots service. */
export async function runTictactoeReview(
  body: unknown,
  opts: { url?: string | null; fetchFn?: typeof fetch; timeoutMs?: number } = {},
): Promise<ReviewOutcome> {
  const parsed = parseTictactoeReviewInput(body);
  if (!parsed.ok) return { status: 400, body: { error: parsed.error } };
  return callService('/analysis/tictactoe', { record: parsed.record }, { timeoutMs: REVIEW_TIMEOUT_MS, ...opts });
}

// ─── pool ────────────────────────────────────────────────────────────────────

/** The most actions (shots, and the afk / resign / leave that ends a match) of a pool match that is reviewed (the bots service has the same limit). */
export const MAX_POOL_ACTIONS = 300;
export const MAX_POOL_RANDOM_SHOTS = 600;
/** A pool review searches for a better shot in every position of the match, so it is given longer than a chess one. */
export const POOL_REVIEW_TIMEOUT_MS = 300_000;

export type PoolParsedInput = { ok: true; record: { setup: { config: PoolConfig }; moves: PoolAction[] }; randomShots?: number } | { ok: false; error: string };

/**
 * Reads what a tenant sent for a pool review: `moves` (the actions of the match: each shot with its player, power, rotation and, under ball in hand, its cue spot,
 * plus the afk / resign / leave that ended it) with an optional `config` (the tenant's gameRules), or `record` (the match record from `game.ended`, whose setup gives the config).
 * The match is replayed here with @beta-gamer/pool, so an illegal one is refused before any work is queued, and the service gets the config resolved and the actions as the package keeps them.
 * `randomShots` (0 to 600, default 80) is optional: more makes the search better and the review slower.
 */
export function parsePoolReviewInput(body: unknown): PoolParsedInput {
  if (!isObj(body)) return { ok: false, error: 'Send { record } or { moves: [action...] }' };
  const rec = body.record !== undefined ? body.record : body.moves !== undefined ? { moves: body.moves, setup: { config: body.config } } : undefined;
  if (!isObj(rec) || !Array.isArray(rec.moves)) return { ok: false, error: 'Send { record } or { moves: [action...] }' };
  if (rec.moves.length > MAX_POOL_ACTIONS) return { ok: false, error: `a match over ${MAX_POOL_ACTIONS} actions is not reviewed` };
  if (rec.moves.length === 0) return { ok: false, error: 'moves is empty' };
  if (rec.moves.some((m) => !isObj(m))) return { ok: false, error: 'each action must be an object' };
  let built;
  try {
    built = buildPoolRecord({ config: isObj(rec.setup) ? rec.setup.config : undefined }, rec.moves as unknown as PoolAction[]);
  } catch {
    return { ok: false, error: 'record is not a legal pool match' };
  }
  if (!built.ok) return { ok: false, error: `record is not a legal pool match (${built.reason} at action ${built.at})` };
  const out: PoolParsedInput = { ok: true, record: { setup: built.record.setup, moves: built.record.moves } };
  if (typeof body.randomShots === 'number' && Number.isFinite(body.randomShots)) out.randomShots = Math.min(MAX_POOL_RANDOM_SHOTS, Math.max(0, Math.round(body.randomShots)));
  return out;
}

/** Reviews a pool match: parses what the tenant sent, then asks the bots service. */
export async function runPoolReview(
  body: unknown,
  opts: { url?: string | null; fetchFn?: typeof fetch; timeoutMs?: number } = {},
): Promise<ReviewOutcome> {
  const parsed = parsePoolReviewInput(body);
  if (!parsed.ok) return { status: 400, body: { error: parsed.error } };
  return callService('/analysis/pool', { record: parsed.record, ...(parsed.randomShots !== undefined ? { randomShots: parsed.randomShots } : {}) }, { timeoutMs: POOL_REVIEW_TIMEOUT_MS, ...opts });
}

// ─── archery ─────────────────────────────────────────────────────────────────

/** The most actions (ready, shot, timeout, leave) of an archery match that is reviewed (the bots service has the same limit). */
export const MAX_ARCHERY_ACTIONS = 400;

export type ArcheryParsedInput = { ok: true; record: { setup: ArcheryMatchRecord['setup']; moves: ArcheryAction[] } } | { ok: false; error: string };

/**
 * Reads what a tenant sent for an archery review: `record` (the archery match record from `game.ended`, of which only `setup` and `moves` are read) or `setup`
 * ({ players, seed, nowMs, config? }) with `moves` (every action in order, each shot with the secret seed the server picked, which is public once the shot is taken).
 * The match is replayed here with @beta-gamer/archery, so an illegal one is refused before the service is asked, and the service gets the setup with its config resolved.
 */
export function parseArcheryReviewInput(body: unknown): ArcheryParsedInput {
  const shape = 'Send { record } or { setup, moves }';
  if (!isObj(body)) return { ok: false, error: shape };
  const rec = body.record !== undefined ? body.record : body;
  if (!isObj(rec) || !isObj(rec.setup) || !Array.isArray(rec.moves)) return { ok: false, error: shape };
  if (rec.moves.length > MAX_ARCHERY_ACTIONS) return { ok: false, error: `a match over ${MAX_ARCHERY_ACTIONS} actions is not reviewed` };
  if (rec.moves.length === 0) return { ok: false, error: 'moves is empty' };
  if (rec.moves.some((m) => !isObj(m))) return { ok: false, error: 'each action must be an object' };
  let built;
  try {
    built = buildArcheryRecord(rec.setup as unknown as Parameters<typeof buildArcheryRecord>[0], rec.moves as unknown as ArcheryAction[]);
  } catch {
    return { ok: false, error: 'record is not a legal archery match' };
  }
  if (!built.ok) return { ok: false, error: built.reason === 'bad_setup' ? 'setup is not valid (two different player ids, a whole-number seed and nowMs)' : `record is not a legal archery match (${built.reason} at action ${built.at})` };
  return { ok: true, record: { setup: built.record.setup, moves: built.record.moves } };
}

/** Reviews an archery match: parses what the tenant sent, then asks the bots service. */
export async function runArcheryReview(
  body: unknown,
  opts: { url?: string | null; fetchFn?: typeof fetch; timeoutMs?: number } = {},
): Promise<ReviewOutcome> {
  const parsed = parseArcheryReviewInput(body);
  if (!parsed.ok) return { status: 400, body: { error: parsed.error } };
  return callService('/analysis/archery', { record: parsed.record }, { timeoutMs: REVIEW_TIMEOUT_MS, ...opts });
}

// ─── chkobe ──────────────────────────────────────────────────────────────────

/** The most actions (plays, draws, penalties, check calls, leavers) of a chkobe match that is reviewed (the bots service has the same limit). */
export const MAX_CHKOBE_ACTIONS = 800;
export const MIN_CHKOBE_ROLLOUTS = 16;
export const MAX_CHKOBE_ROLLOUTS = 300;
/** A chkobe review plays imaginary games for every choice, so it is given longer than a chess one. */
export const CHKOBE_REVIEW_TIMEOUT_MS = 300_000;

type BuiltChkobe = Extract<ReturnType<typeof buildChkobeRecord>, { ok: true }>['record'];

export type ChkobeParsedInput =
  | { ok: true; record: { setup: BuiltChkobe['setup']; moves: ChkobeAction[] }; reveal: ChkobeReveal; playerId: string; rollouts?: number }
  | { ok: false; error: string };

/**
 * Reads what a tenant sent for a chkobe review of ONE player's choices. A chkobe match record is public and has no hands, so the review also needs the cards that
 * player held: the `reveal` the server sent with the record when the match ended (what each player was dealt and drew). The tenant sends `record` (or the record's
 * `setup` and `moves` directly), the `reveal` (or the record's own `reveal`), and `playerId` (left out when the reveal holds only one player).
 * The match is replayed here with @beta-gamer/chkobe and the reveal is checked against it (every card played must have been in the hand the reveal gives), so a wrong or
 * invented hand is refused before any work is queued. Only the asked player's cards go on to the service: a review of one player never needs the others'.
 */
export function parseChkobeReviewInput(body: unknown): ChkobeParsedInput {
  const shape = 'Send { record: { setup, moves }, reveal, playerId } (the record and reveal from the match\'s game.ended)';
  if (!isObj(body)) return { ok: false, error: shape };
  const rec = body.record !== undefined ? body.record : body;
  if (!isObj(rec) || !isObj(rec.setup) || !Array.isArray(rec.moves)) return { ok: false, error: shape };
  const reveal = body.reveal !== undefined ? body.reveal : rec.reveal;
  if (!isObj(reveal) || !isObj(reveal.dealt) || !Array.isArray(reveal.drawn)) return { ok: false, error: 'reveal is missing: send the cards that came with the match (reveal)' };
  if (rec.moves.length > MAX_CHKOBE_ACTIONS) return { ok: false, error: `a match over ${MAX_CHKOBE_ACTIONS} actions is not reviewed` };
  if (rec.moves.length === 0) return { ok: false, error: 'moves is empty' };
  if (rec.moves.some((m) => !isObj(m))) return { ok: false, error: 'each action must be an object' };
  const ids = Object.keys(reveal.dealt);
  const playerId = typeof body.playerId === 'string' ? body.playerId : ids.length === 1 ? ids[0] : undefined;
  if (playerId === undefined) return { ok: false, error: 'say whose choices to review (playerId)' };
  if (!Object.prototype.hasOwnProperty.call(reveal.dealt, playerId)) return { ok: false, error: 'the reveal has no cards for that player' };
  let built;
  try {
    built = buildChkobeRecord(rec.setup as unknown as ChkobeMatchSetup, rec.moves as unknown as ChkobeAction[]);
  } catch {
    return { ok: false, error: 'record is not a legal chkobe match' };
  }
  if (!built.ok) return { ok: false, error: `record is not a legal chkobe match (${built.reason} at action ${built.at})` };
  const checked = verifyReveal({ setup: built.record.setup, moves: built.record.moves, snapshot: built.record.snapshot }, reveal as unknown as ChkobeReveal);
  if (!checked.ok) return { ok: false, error: `the cards do not fit the match (${checked.reason}${checked.at >= 0 ? ` at action ${checked.at}` : ''})` };
  const out: ChkobeParsedInput = {
    ok: true,
    record: { setup: built.record.setup, moves: built.record.moves },
    reveal: revealFor(reveal as unknown as ChkobeReveal, [playerId]),
    playerId,
  };
  if (typeof body.rollouts === 'number' && Number.isFinite(body.rollouts)) out.rollouts = Math.min(MAX_CHKOBE_ROLLOUTS, Math.max(MIN_CHKOBE_ROLLOUTS, Math.round(body.rollouts)));
  return out;
}

/** Reviews one player's choices in a chkobe match: parses and checks what the tenant sent, then asks the bots service. */
export async function runChkobeReview(
  body: unknown,
  opts: { url?: string | null; fetchFn?: typeof fetch; timeoutMs?: number } = {},
): Promise<ReviewOutcome> {
  const parsed = parseChkobeReviewInput(body);
  if (!parsed.ok) return { status: 400, body: { error: parsed.error } };
  return callService(
    '/analysis/chkobe',
    { record: parsed.record, reveal: parsed.reveal, playerId: parsed.playerId, ...(parsed.rollouts !== undefined ? { rollouts: parsed.rollouts } : {}) },
    { timeoutMs: CHKOBE_REVIEW_TIMEOUT_MS, ...opts },
  );
}
