import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildMatchRecord } from '@beta-gamer/connect4';
import { CONNECT4_REVIEW_TIMEOUT_MS, MAX_CONNECT4_MOVES, MAX_NODE_BUDGET, MIN_NODE_BUDGET, REVIEW_TIMEOUT_MS, parseConnect4ReviewInput, runConnect4Review } from '../src/lib/gaas/review';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const GAME = [3, 3, 2, 2, 1, 0, 4];

test('moves are replayed here and sent on as a checked record with the standard board', () => {
  const p = parseConnect4ReviewInput({ moves: GAME });
  assert.ok(p.ok);
  assert.deepEqual(p.record, { moves: GAME, snapshot: { rows: 6, cols: 7, winLength: 4 } });
  assert.equal(p.nodeBudget, undefined);
});

test('another board comes with its config; a match record brings its own snapshot', () => {
  const p = parseConnect4ReviewInput({ moves: [0, 1, 0, 1, 0], config: { rows: 4, cols: 4, winLength: 3 } });
  assert.ok(p.ok);
  assert.deepEqual(p.record.snapshot, { rows: 4, cols: 4, winLength: 3 });
  const built = buildMatchRecord([0, 1, 0, 1, 0], { rows: 4, cols: 4, winLength: 3 });
  assert.ok(built.ok);
  const q = parseConnect4ReviewInput({ record: { ...built.record, snapshot: { ...built.record.snapshot, board: ['lies'] } } });
  assert.ok(q.ok);
  assert.deepEqual(q.record.snapshot, { rows: 4, cols: 4, winLength: 3 }); // only the board settings are read from the snapshot
  const both = parseConnect4ReviewInput({ record: { moves: GAME }, moves: [0] });
  assert.ok(both.ok && both.record.moves.length === GAME.length); // record wins over moves
});

test('nodeBudget is bounded to what the service accepts, and ignored when not a number', () => {
  assert.equal((parseConnect4ReviewInput({ moves: GAME, nodeBudget: 5 }) as { nodeBudget: number }).nodeBudget, MIN_NODE_BUDGET);
  assert.equal((parseConnect4ReviewInput({ moves: GAME, nodeBudget: 1e12 }) as { nodeBudget: number }).nodeBudget, MAX_NODE_BUDGET);
  assert.equal((parseConnect4ReviewInput({ moves: GAME, nodeBudget: 123456.7 }) as { nodeBudget: number }).nodeBudget, 123457);
  assert.equal((parseConnect4ReviewInput({ moves: GAME, nodeBudget: 'lots' }) as { nodeBudget?: number }).nodeBudget, undefined);
});

test('an illegal game is refused with the first bad move; so are junk, empty, fractions, a bad board and too long', () => {
  assert.deepEqual(parseConnect4ReviewInput({ moves: [3, 9] }), { ok: false, error: 'record is not a legal connect-four game (bad_column at move 1)' });
  assert.equal(parseConnect4ReviewInput({ moves: [0, 0, 0, 0, 0, 0, 0] }).ok, false); // a full column
  assert.equal(parseConnect4ReviewInput({ moves: [0, 1, 0, 1, 0, 1, 0, 2] }).ok, false); // a move after the win
  for (const junk of [null, undefined, 5, 'x', [], {}, { moves: 'x' }, { moves: [1.5] }, { moves: ['a'] }, { moves: [null] }, { record: 5 }, { record: {} }]) assert.equal(parseConnect4ReviewInput(junk).ok, false, JSON.stringify(junk));
  assert.deepEqual(parseConnect4ReviewInput({ moves: [] }), { ok: false, error: 'moves is empty' });
  assert.deepEqual(parseConnect4ReviewInput({ moves: [0], config: { rows: 0, cols: 3 } }), { ok: false, error: 'config is not a valid board' });
  assert.deepEqual(parseConnect4ReviewInput({ moves: Array.from({ length: MAX_CONNECT4_MOVES + 1 }, () => 0) }), { ok: false, error: `a game over ${MAX_CONNECT4_MOVES} moves is not reviewed` });
});

test('a good request goes to the service as POST /analysis/connect4 with the checked record, and its report comes back as 200', async () => {
  let seen: { url: string; body: any; method?: string } | null = null;
  const fetchFn = (async (url: string, init: RequestInit) => { seen = { url, body: JSON.parse(String(init.body)), method: init.method }; return json(200, { game: 'connect4', moves: [] }); }) as unknown as typeof fetch;
  const r = await runConnect4Review({ moves: GAME, nodeBudget: 100_000 }, { url: 'http://svc:4100', fetchFn });
  assert.deepEqual(r, { status: 200, body: { game: 'connect4', moves: [] } });
  assert.equal(seen!.url, 'http://svc:4100/analysis/connect4');
  assert.equal(seen!.method, 'POST');
  assert.deepEqual(seen!.body, { record: { moves: GAME, snapshot: { rows: 6, cols: 7, winLength: 4 } }, nodeBudget: 100_000 });
});

test('bad input is a 400 and never reaches the service; no service configured is a 503; the service\'s answers map as for the other games', async () => {
  let called = 0;
  const fetchFn = (async () => { called++; return json(200, {}); }) as unknown as typeof fetch;
  assert.equal((await runConnect4Review({ moves: [] }, { url: 'http://svc', fetchFn })).status, 400);
  assert.deepEqual(await runConnect4Review({ moves: GAME }, { url: null, fetchFn }), { status: 503, body: { error: 'reviews_not_enabled' } });
  assert.equal(called, 0);
  const run = (f: () => Promise<Response>) => runConnect4Review({ moves: GAME }, { url: 'http://svc', fetchFn: f as unknown as typeof fetch });
  assert.deepEqual(await run(async () => json(422, { ok: false, reason: 'illegal_move' })), { status: 422, body: { error: 'illegal_move' } });
  assert.deepEqual(await run(async () => json(429, {})), { status: 429, body: { error: 'busy', retry: true } });
  assert.deepEqual(await run(async () => json(500, { reason: 'boom' })), { status: 502, body: { error: 'boom' } });
  assert.deepEqual(await run(async () => { throw new TypeError('fetch failed'); }), { status: 502, body: { error: 'unreachable' } });
  assert.deepEqual(await run(async () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; }), { status: 504, body: { error: 'timeout' } });
});

test('a connect-four review is given longer than a chess one, and the route needs an API key and stores nothing (wiring)', () => {
  assert.ok(CONNECT4_REVIEW_TIMEOUT_MS > REVIEW_TIMEOUT_MS);
  const mod = readFileSync(new URL('../src/lib/gaas/review.ts', import.meta.url), 'utf8');
  assert.match(mod, /\{ timeoutMs: CONNECT4_REVIEW_TIMEOUT_MS, \.\.\.opts \}/);
  assert.match(mod, /callService\('\/analysis\/connect4'/);
  assert.doesNotMatch(mod, /lib\/games\/connect4|games\/connect4\//);
  const route = readFileSync(new URL('../src/app/v1/review/connect4/route.ts', import.meta.url), 'utf8');
  assert.match(route, /withApiKey\(req/);
  assert.match(route, /runConnect4Review\(body\)/);
  assert.doesNotMatch(route, /supabase|saveGameRecord|dispatchWebhook/);
});
