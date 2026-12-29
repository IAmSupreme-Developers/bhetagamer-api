import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { requestChessReview, reviewSavedRecord, reviewServiceUrl, reviewStatusOf, sanMovesOf, REVIEWED_GAMES } from '../src/lib/gaas/review';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('the service address comes from BOTS_SERVICE_URL, without a trailing slash; unset means off', () => {
  assert.equal(reviewServiceUrl({}), null);
  assert.equal(reviewServiceUrl({ BOTS_SERVICE_URL: '  ' }), null);
  assert.equal(reviewServiceUrl({ BOTS_SERVICE_URL: 'http://localhost:4100/' }), 'http://localhost:4100');
  assert.equal(reviewServiceUrl({ BOTS_SERVICE_URL: 'https://bots.example.com//' }), 'https://bots.example.com');
});

test('stored chess moves become a plain SAN list: move numbers, result marks and junk are dropped', () => {
  assert.deepEqual(sanMovesOf(['1.', 'e4', 'e5', '2.', 'Nf3', '1-0']), ['e4', 'e5', 'Nf3']);
  assert.deepEqual(sanMovesOf(['e4', ' e5 ', 7, null, {}, '', '12...', '0-1', '1/2-1/2', '*', 'O-O']), ['e4', 'e5', 'O-O']);
  assert.deepEqual(sanMovesOf([]), []);
});

test('a review is requested from the service with the moves, and its report is returned', async () => {
  let seen: { url: string; body: unknown; method?: string } | null = null;
  const fetchFn = (async (url: string, init: RequestInit) => { seen = { url, body: JSON.parse(String(init.body)), method: init.method }; return json(200, { plies: 2, moves: [] }); }) as unknown as typeof fetch;
  const r = await requestChessReview(['1.', 'e4', 'e5'], { url: 'http://svc:4100', fetchFn });
  assert.deepEqual(r, { ok: true, report: { plies: 2, moves: [] } });
  assert.deepEqual(seen, { url: 'http://svc:4100/analysis/chess', body: { moves: ['e4', 'e5'] }, method: 'POST' });
});

test('every way the service can fail is a result, never a throw', async () => {
  const mk = (f: () => Promise<Response>) => requestChessReview(['e4'], { url: 'http://svc', fetchFn: f as unknown as typeof fetch });
  assert.deepEqual(await requestChessReview(['e4'], { url: null }), { ok: false, reason: 'not_configured' });
  assert.deepEqual(await mk(async () => json(422, { ok: false, reason: 'illegal_move' })), { ok: false, reason: 'illegal_move', status: 422 });
  assert.deepEqual(await mk(async () => json(502, { ok: false, reason: 'engine_failed' })), { ok: false, reason: 'engine_failed', status: 502 });
  assert.deepEqual(await mk(async () => new Response('<html>', { status: 500 })), { ok: false, reason: 'service_error', status: 500 });
  assert.deepEqual(await mk(async () => new Response('not json', { status: 200 })), { ok: false, reason: 'bad_response', status: 200 });
  assert.deepEqual(await mk(async () => { throw new TypeError('fetch failed'); }), { ok: false, reason: 'unreachable' });
  assert.deepEqual(await mk(async () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; }), { ok: false, reason: 'timeout' });
});

test('a request that takes too long is cut off', async () => {
  const slow = ((_u: string, init: RequestInit) => new Promise((_res, rej) => { init.signal!.addEventListener('abort', () => rej(init.signal!.reason)); })) as unknown as typeof fetch;
  const r = await requestChessReview(['e4'], { url: 'http://svc', fetchFn: slow, timeoutMs: 30 });
  assert.deepEqual(r, { ok: false, reason: 'timeout' });
});

test('a saved chess record is reviewed and the report stored on it', async () => {
  const saved: Array<[string, unknown]> = [];
  const out = await reviewSavedRecord({ id: 'r1', game: 'chess', moves: ['e4'] }, {
    request: async () => ({ ok: true, report: { plies: 1 } }),
    save: async (id, report) => { saved.push([id, report]); },
  });
  assert.equal(out, 'saved');
  assert.deepEqual(saved, [['r1', { plies: 1 }]]);
});

test('other games are skipped without asking the service', async () => {
  let asked = 0;
  for (const game of ['checkers', 'connect4', 'tictactoe', 'pool', 'chkobe', 'ludo', 'archery']) {
    const out = await reviewSavedRecord({ id: 'x', game, moves: [] }, { request: async () => { asked++; return { ok: true, report: {} }; }, save: async () => {} });
    assert.equal(out, 'skipped', game);
  }
  assert.equal(asked, 0);
  assert.deepEqual([...REVIEWED_GAMES], ['chess']);
});

test('no service configured is a quiet skip; a failing service or a failing save is reported as failed and never throws', async () => {
  const save = async () => { throw new Error('column "analysis" does not exist'); };
  assert.equal(await reviewSavedRecord({ id: 'r', game: 'chess', moves: [] }, { request: async () => ({ ok: false, reason: 'not_configured' }), save }), 'skipped');
  assert.equal(await reviewSavedRecord({ id: 'r', game: 'chess', moves: [] }, { request: async () => ({ ok: false, reason: 'unreachable' }), save }), 'failed');
  assert.equal(await reviewSavedRecord({ id: 'r', game: 'chess', moves: [] }, { request: async () => ({ ok: true, report: {} }), save }), 'failed');
  assert.equal(await reviewSavedRecord({ id: 'r', game: 'chess', moves: [] }, { request: async () => { throw new Error('boom'); }, save: async () => {} }), 'failed');
});

test('what a tenant sees: ready with the review, pending while it is made, unavailable when it never will be', () => {
  assert.deepEqual(reviewStatusOf({ game: 'chess', analysis: { plies: 3 } }, true), { status: 'ready', review: { plies: 3 } });
  assert.deepEqual(reviewStatusOf({ game: 'chess', analysis: { plies: 3 } }, false), { status: 'ready', review: { plies: 3 } }); // a stored review is shown even if the service is later turned off
  assert.deepEqual(reviewStatusOf({ game: 'chess' }, true), { status: 'pending' });
  assert.deepEqual(reviewStatusOf({ game: 'chess', analysis: null }, true), { status: 'pending' });
  assert.deepEqual(reviewStatusOf({ game: 'chess' }, false), { status: 'unavailable', reason: 'reviews_not_enabled' });
  assert.deepEqual(reviewStatusOf({ game: 'pool', analysis: { a: 1 } }, true), { status: 'unavailable', reason: 'game_not_supported' });
});

test('the match-end save really asks for a review after saving the record and the grades (wiring)', () => {
  const src = readFileSync(new URL('../src/lib/game-engine-multi/utils/persistGameRecord.ts', import.meta.url), 'utf8');
  assert.match(src, /reviewSavedRecord\(record, \{ request: \(moves\) => requestChessReview\(moves\), save: saveGameAnalysis \}\)/);
  assert.ok(src.indexOf('savePlayerGrades(record.id, grades)') < src.indexOf('reviewSavedRecord('), 'the review comes after the record and grades are saved');
  const route = readFileSync(new URL('../src/app/v1/sessions/[id]/review/route.ts', import.meta.url), 'utf8');
  assert.match(route, /session\.tenantId !== ctx\.tenant\.id/); // a tenant cannot read another tenant's review
  assert.match(route, /getGameRecordBySession\(ctx\.tenant\.id/);
});
