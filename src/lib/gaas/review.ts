/**
 * Game review: after a chess match the platform asks the bots service (which runs Stockfish) to rate every move, and keeps the answer on the
 * game record. Nothing here ever throws or delays a match: a review that cannot be had (no service configured, service down, a game that is too
 * long) is logged and simply absent, and a tenant reading the record sees "pending" or "unavailable".
 *
 * The service address is BOTS_SERVICE_URL (for example http://localhost:4100). Unset means reviews are off.
 */

export type ReviewResult = { ok: true; report: unknown } | { ok: false; reason: string; status?: number };

/** What a tenant sees when it asks for a record's review. */
export type ReviewStatus =
  | { status: 'ready'; review: unknown }
  | { status: 'pending' }
  | { status: 'unavailable'; reason: string };

export const REVIEW_TIMEOUT_MS = 120_000;
/** Games that get a review. Others are not supported by the bots service yet. */
export const REVIEWED_GAMES: ReadonlyArray<string> = ['chess'];

const RESULT_TOKENS = /^(1-0|0-1|1\/2-1\/2|\*)$/;

export function reviewServiceUrl(env: Record<string, string | undefined> = process.env): string | null {
  const raw = env.BOTS_SERVICE_URL?.trim();
  return raw ? raw.replace(/\/+$/, '') : null;
}

/** The SAN moves of a stored chess record: strings only, with move numbers and result marks dropped. */
export function sanMovesOf(moves: ReadonlyArray<unknown>): string[] {
  return moves
    .filter((m): m is string => typeof m === 'string')
    .map((m) => m.trim())
    .filter((m) => m && !/^\d+\.+$/.test(m) && !RESULT_TOKENS.test(m));
}

/** Asks the bots service for a chess review. Never throws. */
export async function requestChessReview(
  moves: ReadonlyArray<unknown>,
  opts: { url?: string | null; fetchFn?: typeof fetch; timeoutMs?: number } = {},
): Promise<ReviewResult> {
  const url = opts.url === undefined ? reviewServiceUrl() : opts.url;
  if (!url) return { ok: false, reason: 'not_configured' };
  const fetchFn = opts.fetchFn ?? fetch;
  try {
    const res = await fetchFn(`${url}/analysis/chess`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ moves: sanMovesOf(moves) }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? REVIEW_TIMEOUT_MS),
    });
    const body = (await res.json().catch(() => null)) as { reason?: string } | null;
    if (!res.ok) return { ok: false, reason: body?.reason ?? 'service_error', status: res.status };
    if (!body || typeof body !== 'object') return { ok: false, reason: 'bad_response', status: res.status };
    return { ok: true, report: body };
  } catch (err) {
    return { ok: false, reason: (err as Error)?.name === 'TimeoutError' ? 'timeout' : 'unreachable' };
  }
}

/**
 * Reviews a saved record and stores the report. Dependencies are passed in so this can be tested without a database or a service.
 * Returns what happened; never throws.
 */
export async function reviewSavedRecord(
  record: { id: string; game: string; moves: ReadonlyArray<unknown> },
  deps: { request: (moves: ReadonlyArray<unknown>) => Promise<ReviewResult>; save: (recordId: string, report: unknown) => Promise<void> },
): Promise<'saved' | 'skipped' | 'failed'> {
  if (!REVIEWED_GAMES.includes(record.game)) return 'skipped';
  try {
    const r = await deps.request(record.moves);
    if (!r.ok) {
      if (r.reason !== 'not_configured') console.warn(`[review] ${record.game} record ${record.id} not reviewed: ${r.reason}`);
      return r.reason === 'not_configured' ? 'skipped' : 'failed';
    }
    await deps.save(record.id, r.report);
    return 'saved';
  } catch (err) {
    console.error('[review] saving the review failed:', err);
    return 'failed';
  }
}

/** The answer for a tenant asking about a record: ready, still being made, or not going to exist. */
export function reviewStatusOf(record: { game: string; analysis?: unknown }, serviceConfigured: boolean): ReviewStatus {
  if (!REVIEWED_GAMES.includes(record.game)) return { status: 'unavailable', reason: 'game_not_supported' };
  if (record.analysis !== undefined && record.analysis !== null) return { status: 'ready', review: record.analysis };
  if (!serviceConfigured) return { status: 'unavailable', reason: 'reviews_not_enabled' };
  return { status: 'pending' };
}
