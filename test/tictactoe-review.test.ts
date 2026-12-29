import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildMatchRecord } from '@beta-gamer/tictactoe';
import { MAX_TICTACTOE_MOVES, parseTictactoeReviewInput, runTictactoeReview } from '../src/lib/gaas/review';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const GAME = [4, 0, 8, 2, 6];

test('moves are replayed here and sent on as a checked list; a match record brings only its moves', () => {
  assert.deepEqual(parseTictactoeReviewInput({ moves: GAME }), { ok: true, record: { moves: GAME } });
  const built = buildMatchRecord(GAME);
  assert.ok(built.ok);
  assert.deepEqual(parseTictactoeReviewInput({ record: { ...built.record, snapshot: 'lies' } }), { ok: true, record: { moves: GAME } });
  assert.deepEqual(parseTictactoeReviewInput({ record: { moves: GAME }, moves: [1] }), { ok: true, record: { moves: GAME } }); // record wins over moves
});

test('an illegal game is refused with the first bad move; so are junk, empty, fractions and too long', () => {
  assert.deepEqual(parseTictactoeReviewInput({ moves: [0, 0] }), { ok: false, error: 'record is not a legal tic-tac-toe game (occupied at move 1)' });
  assert.deepEqual(parseTictactoeReviewInput({ moves: [9] }), { ok: false, error: 'record is not a legal tic-tac-toe game (bad_cell at move 0)' });
  assert.equal(parseTictactoeReviewInput({ moves: [0, 3, 1, 4, 2, 5] }).ok, false); // a move after the win
  for (const junk of [null, undefined, 5, 'x', [], {}, { moves: 'x' }, { moves: [1.5] }, { moves: ['a'] }, { moves: [null] }, { record: 5 }, { record: {} }]) assert.equal(parseTictactoeReviewInput(junk).ok, false, JSON.stringify(junk));
  assert.deepEqual(parseTictactoeReviewInput({ moves: [] }), { ok: false, error: 'moves is empty' });
  assert.deepEqual(parseTictactoeReviewInput({ moves: new Array(MAX_TICTACTOE_MOVES + 1).fill(0) }), { ok: false, error: `a tic-tac-toe game has at most ${MAX_TICTACTOE_MOVES} moves` });
});

test('a good request goes to the service as POST /analysis/tictactoe with the checked record, and its report comes back as 200', async () => {
  let seen: { url: string; body: any; method?: string } | null = null;
  const fetchFn = (async (url: string, init: RequestInit) => { seen = { url, body: JSON.parse(String(init.body)), method: init.method }; return json(200, { game: 'tictactoe', moves: [] }); }) as unknown as typeof fetch;
  const r = await runTictactoeReview({ moves: GAME }, { url: 'http://svc:4100', fetchFn });
  assert.deepEqual(r, { status: 200, body: { game: 'tictactoe', moves: [] } });
  assert.equal(seen!.url, 'http://svc:4100/analysis/tictactoe');
  assert.equal(seen!.method, 'POST');
  assert.deepEqual(seen!.body, { record: { moves: GAME } });
});

test('bad input is a 400 and never reaches the service; no service configured is a 503; the service\'s answers map as for the other games', async () => {
  let called = 0;
  const fetchFn = (async () => { called++; return json(200, {}); }) as unknown as typeof fetch;
  assert.equal((await runTictactoeReview({ moves: [] }, { url: 'http://svc', fetchFn })).status, 400);
  assert.deepEqual(await runTictactoeReview({ moves: GAME }, { url: null, fetchFn }), { status: 503, body: { error: 'reviews_not_enabled' } });
  assert.equal(called, 0);
  const run = (f: () => Promise<Response>) => runTictactoeReview({ moves: GAME }, { url: 'http://svc', fetchFn: f as unknown as typeof fetch });
  assert.deepEqual(await run(async () => json(422, { ok: false, reason: 'illegal_move' })), { status: 422, body: { error: 'illegal_move' } });
  assert.deepEqual(await run(async () => json(500, { reason: 'boom' })), { status: 502, body: { error: 'boom' } });
  assert.deepEqual(await run(async () => { throw new TypeError('fetch failed'); }), { status: 502, body: { error: 'unreachable' } });
  assert.deepEqual(await run(async () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; }), { status: 504, body: { error: 'timeout' } });
});

test('the route needs an API key and stores nothing, and the review module never reads the tic-tac-toe server code (wiring)', () => {
  const mod = readFileSync(new URL('../src/lib/gaas/review.ts', import.meta.url), 'utf8');
  assert.match(mod, /callService\('\/analysis\/tictactoe'/);
  assert.doesNotMatch(mod, /lib\/games\/tictactoe|games\/tictactoe\//);
  const route = readFileSync(new URL('../src/app/v1/review/tictactoe/route.ts', import.meta.url), 'utf8');
  assert.match(route, /withApiKey\(req/);
  assert.match(route, /runTictactoeReview\(body\)/);
  assert.doesNotMatch(route, /supabase|saveGameRecord|dispatchWebhook/);
});
