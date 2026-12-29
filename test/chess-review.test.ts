import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildMatchRecord } from '@beta-gamer/chess';
import { MAX_REVIEW_PLIES, parseReviewInput, reviewServiceUrl, runReview, sanMovesOf } from '../src/lib/gaas/review';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const FOOL_ACTIONS = [
  { type: 'move', move: 'f3', elapsedMs: 1000 }, { type: 'move', move: 'e5', elapsedMs: 2000 },
  { type: 'move', move: 'g4', elapsedMs: 3000 }, { type: 'move', move: 'Qh4#', elapsedMs: 500 },
];

test('the service address comes from BOTS_SERVICE_URL, without a trailing slash; unset means off', () => {
  assert.equal(reviewServiceUrl({}), null);
  assert.equal(reviewServiceUrl({ BOTS_SERVICE_URL: '  ' }), null);
  assert.equal(reviewServiceUrl({ BOTS_SERVICE_URL: 'http://localhost:4100/' }), 'http://localhost:4100');
  assert.equal(reviewServiceUrl({ BOTS_SERVICE_URL: 'https://bots.example.com//' }), 'https://bots.example.com');
});

test('loose moves become a plain SAN list: move numbers, result marks and junk are dropped', () => {
  assert.deepEqual(sanMovesOf(['1.', 'e4', 'e5', '2.', 'Nf3', '1-0']), ['e4', 'e5', 'Nf3']);
  assert.deepEqual(sanMovesOf(['e4', ' e5 ', 7, null, {}, '', '12...', '0-1', '1/2-1/2', '*', 'O-O']), ['e4', 'e5', 'O-O']);
});

test('moves: a SAN list is accepted, an empty or wrong one is not', () => {
  assert.deepEqual(parseReviewInput({ moves: ['e4', 'e5'] }), { ok: true, payload: { moves: ['e4', 'e5'] } });
  assert.deepEqual(parseReviewInput({ moves: ['1.', 'e4', '1-0'], depth: 10 }), { ok: true, payload: { moves: ['e4'] }, depth: 10 });
  for (const bad of [{ moves: [] }, { moves: ['1.', '1-0'] }, { moves: 'e4' }, { moves: {} }]) assert.equal(parseReviewInput(bad).ok, false);
  assert.equal(parseReviewInput({ moves: Array.from({ length: MAX_REVIEW_PLIES + 1 }, () => 'Nf3') }).ok, false);
  assert.equal(parseReviewInput({ moves: Array.from({ length: MAX_REVIEW_PLIES }, () => 'Nf3') }).ok, true);
});

test('pgn: a whole game, with headers and a result, is read into its moves', () => {
  const pgn = '[Event "x"]\n[Result "0-1"]\n\n1. f3 e5 2. g4 Qh4# 0-1';
  assert.deepEqual(parseReviewInput({ pgn }), { ok: true, payload: { moves: ['f3', 'e5', 'g4', 'Qh4#'] } });
  assert.deepEqual(parseReviewInput({ pgn: '1. e4 e5 2. Nf3' }), { ok: true, payload: { moves: ['e4', 'e5', 'Nf3'] } });
  for (const bad of [{ pgn: '' }, { pgn: 'hello' }, { pgn: '1. e4 e4' }, { pgn: 5 }, { pgn: 'x'.repeat(20_001) }]) assert.equal(parseReviewInput(bad).ok, false, JSON.stringify(bad).slice(0, 40));
});

const shuffle = (rounds: number) => Array.from({ length: rounds }, (_, i) => `${i * 2 + 1}. Nf3 Nf6 ${i * 2 + 2}. Ng1 Ng8`).join(' '); // 4 plies a round, legal for ever

test('pgn: size limits, on the text and on the number of moves', () => {
  assert.equal(parseReviewInput({ pgn: shuffle(100) }).ok, true); // 400 plies
  assert.equal(parseReviewInput({ pgn: shuffle(101) }).ok, false); // 404 plies
  assert.equal(parseReviewInput({ pgn: '1. e4 {' + 'a'.repeat(20_000) + '} e5' }).ok, false); // legal, but too much text
  assert.equal(parseReviewInput({ pgn: '1. e4 {' + 'a'.repeat(100) + '} e5' }).ok, true);
});

test('record: the match record from game.ended is replayed here and sent on as a checked record', () => {
  const built = buildMatchRecord(undefined, FOOL_ACTIONS as never);
  assert.ok(built.ok);
  const p = parseReviewInput({ record: { setup: built.record.setup, moves: FOOL_ACTIONS, snapshot: { moves: ['LIES'] } } });
  assert.ok(p.ok);
  assert.ok('record' in p.payload);
  assert.deepEqual(p.payload.record.snapshot.moves, ['f3', 'e5', 'g4', 'Qh4#']); // rebuilt from the actions, not the sent snapshot
  assert.deepEqual(p.payload.record.snapshot.result, { winner: 'black', reason: 'checkmate' });
  assert.equal(parseReviewInput({ record: { moves: FOOL_ACTIONS } }).ok, true); // setup is optional
});

test('record: an illegal or malformed record is refused with a reason', () => {
  const illegal = parseReviewInput({ record: { moves: [{ type: 'move', move: 'e4', elapsedMs: 1 }, { type: 'move', move: 'e4', elapsedMs: 1 }] } });
  assert.deepEqual(illegal, { ok: false, error: 'record is not a legal chess match (invalid_move at action 1)' });
  for (const bad of [{ record: 5 }, { record: {} }, { record: { moves: 'x' } }, { record: [] }]) assert.equal(parseReviewInput(bad).ok, false, JSON.stringify(bad));
  assert.deepEqual(parseReviewInput({ record: { moves: Array.from({ length: MAX_REVIEW_PLIES * 3 + 1 }, () => ({ type: 'draw' })) } }), { ok: false, error: 'record is too long' });
});

test('record wins over moves, moves over pgn; nothing at all is refused', () => {
  const both = parseReviewInput({ record: { moves: FOOL_ACTIONS }, moves: ['e4'], pgn: '1. d4' });
  assert.ok(both.ok && 'record' in both.payload);
  const mp = parseReviewInput({ moves: ['e4'], pgn: '1. d4' });
  assert.ok(mp.ok && 'moves' in mp.payload && mp.payload.moves[0] === 'e4');
  for (const bad of [null, undefined, 5, 'e4', [], {}]) assert.equal(parseReviewInput(bad).ok, false);
});

test('a good request goes to the service as POST /analysis/chess and its report comes back as 200', async () => {
  let seen: { url: string; body: unknown; method?: string } | null = null;
  const fetchFn = (async (url: string, init: RequestInit) => { seen = { url, body: JSON.parse(String(init.body)), method: init.method }; return json(200, { plies: 2, moves: [] }); }) as unknown as typeof fetch;
  const r = await runReview({ moves: ['1.', 'e4', 'e5'], depth: 9 }, { url: 'http://svc:4100', fetchFn });
  assert.deepEqual(r, { status: 200, body: { plies: 2, moves: [] } });
  assert.deepEqual(seen, { url: 'http://svc:4100/analysis/chess', body: { moves: ['e4', 'e5'], depth: 9 }, method: 'POST' });
});

test('bad input is a 400 and never reaches the service; no service configured is a 503', async () => {
  let called = 0;
  const fetchFn = (async () => { called++; return json(200, {}); }) as unknown as typeof fetch;
  const bad = await runReview({ moves: [] }, { url: 'http://svc', fetchFn });
  assert.equal(bad.status, 400);
  assert.deepEqual(await runReview({ moves: ['e4'] }, { url: null, fetchFn }), { status: 503, body: { error: 'reviews_not_enabled' } });
  assert.equal(called, 0);
});

test('every way the service can answer maps to a status, and nothing throws', async () => {
  const run = (f: () => Promise<Response>) => runReview({ moves: ['e4'] }, { url: 'http://svc', fetchFn: f as unknown as typeof fetch });
  assert.deepEqual(await run(async () => json(422, { ok: false, reason: 'illegal_move' })), { status: 422, body: { error: 'illegal_move' } });
  assert.deepEqual(await run(async () => json(422, { ok: false, reason: 'too_long' })), { status: 422, body: { error: 'too_long' } });
  assert.deepEqual(await run(async () => json(429, { error: 'x' })), { status: 429, body: { error: 'busy', retry: true } });
  assert.deepEqual(await run(async () => json(502, { ok: false, reason: 'engine_failed' })), { status: 502, body: { error: 'engine_failed' } });
  assert.deepEqual(await run(async () => new Response('<html>', { status: 500 })), { status: 502, body: { error: 'service_error' } });
  assert.deepEqual(await run(async () => new Response('not json', { status: 200 })), { status: 502, body: { error: 'bad_response' } });
  assert.deepEqual(await run(async () => { throw new TypeError('fetch failed'); }), { status: 502, body: { error: 'unreachable' } });
  assert.deepEqual(await run(async () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; }), { status: 504, body: { error: 'timeout' } });
});

test('a request that takes too long is cut off', async () => {
  const slow = ((_u: string, init: RequestInit) => new Promise((_res, rej) => { init.signal!.addEventListener('abort', () => rej(init.signal!.reason)); })) as unknown as typeof fetch;
  assert.deepEqual(await runReview({ moves: ['e4'] }, { url: 'http://svc', fetchFn: slow, timeoutMs: 30 }), { status: 504, body: { error: 'timeout' } });
});

test('the route needs an API key and stores nothing (wiring)', () => {
  const route = readFileSync(new URL('../src/app/v1/review/chess/route.ts', import.meta.url), 'utf8');
  assert.match(route, /withApiKey\(req/);
  assert.match(route, /runReview\(body\)/);
  assert.doesNotMatch(route, /supabase|saveGameRecord|dispatchWebhook/);
  const persist = readFileSync(new URL('../src/lib/game-engine-multi/utils/persistGameRecord.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(persist, /review|analysis/i); // matches are not reviewed behind the tenant's back
});
