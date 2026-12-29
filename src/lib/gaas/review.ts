/**
 * Game review on request. A tenant sends a finished chess game (the match record from its `game.ended` webhook, a plain list of moves, or a
 * PGN) and gets back the review: every move rated, each player's accuracy, grade and performance rating, and the match details. Nothing is
 * stored here and no event is sent; anyone can ask again for any game, old or new, by sending it again.
 *
 * The rating maths is @beta-gamer/chess; the engine that evaluates the positions (Stockfish) runs in the bots service, whose address is
 * BOTS_SERVICE_URL (for example http://localhost:4100). Unset means reviews are off (the endpoint answers 503).
 */
import { Chess } from 'chess.js';
import { buildMatchRecord } from '@beta-gamer/chess';
import type { ChessAction, ChessMatchRecord } from '@beta-gamer/chess';

export const REVIEW_TIMEOUT_MS = 120_000;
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

/** Asks the bots service and maps its answer to an HTTP status and body for the tenant. Never throws. */
export async function runReview(
  body: unknown,
  opts: { url?: string | null; fetchFn?: typeof fetch; timeoutMs?: number } = {},
): Promise<ReviewOutcome> {
  const parsed = parseReviewInput(body);
  if (!parsed.ok) return { status: 400, body: { error: parsed.error } };

  const url = opts.url === undefined ? reviewServiceUrl() : opts.url;
  if (!url) return { status: 503, body: { error: 'reviews_not_enabled' } };

  const fetchFn = opts.fetchFn ?? fetch;
  try {
    const res = await fetchFn(`${url}/analysis/chess`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...parsed.payload, ...(parsed.depth !== undefined ? { depth: parsed.depth } : {}) }),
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
