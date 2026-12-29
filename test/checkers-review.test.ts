import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyMove, initialState, legalMoves, toLegacyMove } from '@beta-gamer/checkers';
import type { CkMove, CkState } from '@beta-gamer/checkers';
import { CHECKERS_REVIEW_TIMEOUT_MS, MAX_CHECKERS_DEPTH, MAX_CHECKERS_MOVES, MIN_CHECKERS_DEPTH, REVIEW_TIMEOUT_MS, parseCheckersReviewInput, runCheckersReview } from '../src/lib/gaas/review';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
function game(n: number): CkMove[] {
  let s: CkState = initialState(); const out: CkMove[] = [];
  for (let i = 0; i < n; i++) { const ms = legalMoves(s); const m = ms[i % ms.length]!; out.push(m); s = (applyMove(s, m) as { state: CkState }).state; }
  return out;
}
const GAME = game(10);

test('moves are replayed here and sent on in the package\'s own shape, whichever shape they came in', () => {
  const p = parseCheckersReviewInput({ moves: GAME });
  assert.ok(p.ok);
  assert.deepEqual(p.record.moves, GAME);
  assert.equal(p.depth, undefined);
  const old = parseCheckersReviewInput({ moves: GAME.map(toLegacyMove) });
  assert.ok(old.ok);
  assert.deepEqual(old.record.moves, GAME); // an old { from, to, captures? } turn is matched to the legal move it means
  const rec = parseCheckersReviewInput({ record: { moves: GAME, snapshot: 'ignored' }, moves: [] });
  assert.ok(rec.ok && rec.record.moves.length === GAME.length); // record wins over moves
});

test('depth is bounded to what the service accepts, and ignored when not a number', () => {
  assert.equal((parseCheckersReviewInput({ moves: GAME, depth: 0 }) as { depth: number }).depth, MIN_CHECKERS_DEPTH);
  assert.equal((parseCheckersReviewInput({ moves: GAME, depth: 99 }) as { depth: number }).depth, MAX_CHECKERS_DEPTH);
  assert.equal((parseCheckersReviewInput({ moves: GAME, depth: 5.6 }) as { depth: number }).depth, 6);
  assert.equal((parseCheckersReviewInput({ moves: GAME, depth: 'deep' }) as { depth?: number }).depth, undefined);
});

test('an illegal game is refused with the first bad turn; so are junk, empty and too long', () => {
  const bad = [...GAME.slice(0, 4), { from: 0, path: [1], captures: [] }, ...GAME.slice(5)];
  assert.deepEqual(parseCheckersReviewInput({ moves: bad }), { ok: false, error: 'record is not a legal checkers game (illegal_move at move 4)' });
  assert.equal(parseCheckersReviewInput({ moves: [GAME[0], GAME[0]] }).ok, false); // the same turn twice
  for (const junk of [null, undefined, 5, 'x', [], {}, { moves: 'x' }, { moves: [1] }, { moves: [null] }, { record: 5 }, { record: {} }]) assert.equal(parseCheckersReviewInput(junk).ok, false, JSON.stringify(junk));
  assert.deepEqual(parseCheckersReviewInput({ moves: [] }), { ok: false, error: 'moves is empty' });
  assert.deepEqual(parseCheckersReviewInput({ moves: new Array(MAX_CHECKERS_MOVES + 1).fill({ from: 0, path: [], captures: [] }) }), { ok: false, error: `a game over ${MAX_CHECKERS_MOVES} moves is not reviewed` });
});

test('a good request goes to the service as POST /analysis/checkers with the checked record, and its report comes back as 200', async () => {
  let seen: { url: string; body: any; method?: string } | null = null;
  const fetchFn = (async (url: string, init: RequestInit) => { seen = { url, body: JSON.parse(String(init.body)), method: init.method }; return json(200, { game: 'checkers', moves: [] }); }) as unknown as typeof fetch;
  const r = await runCheckersReview({ moves: GAME.map(toLegacyMove), depth: 5 }, { url: 'http://svc:4100', fetchFn });
  assert.deepEqual(r, { status: 200, body: { game: 'checkers', moves: [] } });
  assert.equal(seen!.url, 'http://svc:4100/analysis/checkers');
  assert.equal(seen!.method, 'POST');
  assert.deepEqual(seen!.body, { record: { moves: GAME }, depth: 5 });
});

test('bad input is a 400 and never reaches the service; no service configured is a 503; the service\'s answers map as for the other games', async () => {
  let called = 0;
  const fetchFn = (async () => { called++; return json(200, {}); }) as unknown as typeof fetch;
  assert.equal((await runCheckersReview({ moves: [] }, { url: 'http://svc', fetchFn })).status, 400);
  assert.deepEqual(await runCheckersReview({ moves: GAME }, { url: null, fetchFn }), { status: 503, body: { error: 'reviews_not_enabled' } });
  assert.equal(called, 0);
  const run = (f: () => Promise<Response>) => runCheckersReview({ moves: GAME }, { url: 'http://svc', fetchFn: f as unknown as typeof fetch });
  assert.deepEqual(await run(async () => json(422, { ok: false, reason: 'illegal_move' })), { status: 422, body: { error: 'illegal_move' } });
  assert.deepEqual(await run(async () => json(429, {})), { status: 429, body: { error: 'busy', retry: true } });
  assert.deepEqual(await run(async () => json(500, { reason: 'boom' })), { status: 502, body: { error: 'boom' } });
  assert.deepEqual(await run(async () => { throw new TypeError('fetch failed'); }), { status: 502, body: { error: 'unreachable' } });
  assert.deepEqual(await run(async () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; }), { status: 504, body: { error: 'timeout' } });
});

test('a checkers review is given longer than a chess one, and the route needs an API key and stores nothing (wiring)', () => {
  assert.ok(CHECKERS_REVIEW_TIMEOUT_MS > REVIEW_TIMEOUT_MS);
  const mod = readFileSync(new URL('../src/lib/gaas/review.ts', import.meta.url), 'utf8');
  assert.match(mod, /\{ timeoutMs: CHECKERS_REVIEW_TIMEOUT_MS, \.\.\.opts \}/);
  assert.match(mod, /callService\('\/analysis\/checkers'/);
  assert.doesNotMatch(mod, /lib\/games\/checkers|games\/checkers\//);
  const route = readFileSync(new URL('../src/app/v1/review/checkers/route.ts', import.meta.url), 'utf8');
  assert.match(route, /withApiKey\(req/);
  assert.match(route, /runCheckersReview\(body\)/);
  assert.doesNotMatch(route, /supabase|saveGameRecord|dispatchWebhook/);
});
