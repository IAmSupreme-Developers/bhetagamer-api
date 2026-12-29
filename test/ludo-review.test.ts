import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyMove, applyRoll, buildMatchRecord, initialState, legalTokenMoves } from '@beta-gamer/ludo';
import type { LudoAction } from '@beta-gamer/ludo';
import { LUDO_REVIEW_TIMEOUT_MS, MAX_LUDO_ACTIONS, MAX_ROLLOUTS, MIN_ROLLOUTS, REVIEW_TIMEOUT_MS, parseLudoReviewInput, runLudoReview } from '../src/lib/gaas/review';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A real, legal two-player game (seeded dice, random tokens) up to the first finisher. */
function legalGame(seed: number, maxActions = 400): { setup: { players: string[] }; moves: LudoAction[] } {
  let a = seed | 0;
  const rnd = () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const players = ['p0', 'p1'];
  let s = initialState(players);
  const moves: LudoAction[] = [];
  while (!s.gameOver && s.winners.length === 0 && moves.length < maxActions) {
    const me = s.players[s.currentTurn].id;
    const dice = Math.floor(rnd() * 6) + 1;
    const r = applyRoll(s, { playerId: me, dice }); if (!r.ok) break;
    moves.push({ type: 'roll', playerId: me, dice }); s = r.state;
    if (!s.rolled) continue;
    const legal = legalTokenMoves(s);
    const tokenId = legal[Math.floor(rnd() * legal.length)];
    const m = applyMove(s, { playerId: me, tokenId }); if (!m.ok) break;
    moves.push({ type: 'move', playerId: me, tokenId }); s = m.state;
  }
  return { setup: { players }, moves };
}

test('setup and moves are replayed here and sent on as a checked record', () => {
  const g = legalGame(5, 120);
  const p = parseLudoReviewInput(g);
  assert.ok(p.ok);
  assert.deepEqual(p.record.moves, g.moves);
  assert.deepEqual(p.record.setup.players, ['p0', 'p1']);
  assert.deepEqual(p.record.setup.colors, ['red', 'blue']); // filled in by the package
  assert.equal(p.rollouts, undefined);
});

test('a match record from game.ended works too, and the sent snapshot is never trusted', () => {
  const g = legalGame(6, 120);
  const built = buildMatchRecord(g.setup, g.moves);
  assert.ok(built.ok);
  const p = parseLudoReviewInput({ record: { ...built.record, snapshot: { lies: true } } });
  assert.ok(p.ok);
  assert.deepEqual(p.record.snapshot, built.record.snapshot);
  const both = parseLudoReviewInput({ record: built.record, setup: { players: ['x'] }, moves: [] });
  assert.ok(both.ok && both.record.setup.players.join() === 'p0,p1'); // record wins over setup and moves
});

test('rollouts are bounded to the range the service accepts, and ignored when not a number', () => {
  const g = legalGame(7, 60);
  assert.equal((parseLudoReviewInput({ ...g, rollouts: 1 }) as { rollouts: number }).rollouts, MIN_ROLLOUTS);
  assert.equal((parseLudoReviewInput({ ...g, rollouts: 99999 }) as { rollouts: number }).rollouts, MAX_ROLLOUTS);
  assert.equal((parseLudoReviewInput({ ...g, rollouts: 80.4 }) as { rollouts: number }).rollouts, 80);
  assert.equal((parseLudoReviewInput({ ...g, rollouts: 'lots' }) as { rollouts?: number }).rollouts, undefined);
  assert.equal((parseLudoReviewInput({ ...g, rollouts: NaN }) as { rollouts?: number }).rollouts, undefined);
});

test('an illegal game is refused with the first bad action; so are junk, empty and too long', () => {
  const g = legalGame(8, 40);
  const bad = parseLudoReviewInput({ setup: g.setup, moves: [...g.moves.slice(0, 6), { type: 'move', playerId: 'p0', tokenId: 'nope' }] });
  assert.equal(bad.ok, false);
  assert.match((bad as { error: string }).error, /not a legal ludo match \(.+ at action \d+\)/);
  for (const junk of [null, undefined, 5, 'x', [], {}, { record: 5 }, { record: {} }, { setup: 1, moves: [] }, { setup: { players: [] }, moves: 'x' }, { setup: { players: [1] }, moves: [{}] }]) {
    assert.equal(parseLudoReviewInput(junk).ok, false, JSON.stringify(junk));
  }
  assert.deepEqual(parseLudoReviewInput({ setup: g.setup, moves: [] }), { ok: false, error: 'moves is empty' });
  assert.equal(parseLudoReviewInput({ setup: { players: [] }, moves: [{ type: 'roll', playerId: 'a', dice: 1 }] }).ok, false); // a setup the package refuses is refused, not thrown
  assert.deepEqual(parseLudoReviewInput({ setup: g.setup, moves: Array.from({ length: MAX_LUDO_ACTIONS + 1 }, () => ({ type: 'roll', playerId: 'p0', dice: 1 })) }), { ok: false, error: `a game over ${MAX_LUDO_ACTIONS} actions is not reviewed` });
});

test('a good request goes to the service as POST /analysis/ludo with the checked record, and its report comes back as 200', async () => {
  const g = legalGame(9, 60);
  let seen: { url: string; body: any; method?: string } | null = null;
  const fetchFn = (async (url: string, init: RequestInit) => { seen = { url, body: JSON.parse(String(init.body)), method: init.method }; return json(200, { game: 'ludo', players: [] }); }) as unknown as typeof fetch;
  const r = await runLudoReview({ ...g, rollouts: 40 }, { url: 'http://svc:4100', fetchFn });
  assert.deepEqual(r, { status: 200, body: { game: 'ludo', players: [] } });
  assert.equal(seen!.url, 'http://svc:4100/analysis/ludo');
  assert.equal(seen!.method, 'POST');
  assert.equal(seen!.body.rollouts, 40);
  assert.deepEqual(seen!.body.record.moves, g.moves);
  assert.equal(seen!.body.record.setup.colors.join(), 'red,blue');
});

test('bad input is a 400 and never reaches the service; no service configured is a 503; the service\'s answers map as for chess', async () => {
  const g = legalGame(10, 60);
  let called = 0;
  const fetchFn = (async () => { called++; return json(200, {}); }) as unknown as typeof fetch;
  assert.equal((await runLudoReview({ moves: [] }, { url: 'http://svc', fetchFn })).status, 400);
  assert.deepEqual(await runLudoReview(g, { url: null, fetchFn }), { status: 503, body: { error: 'reviews_not_enabled' } });
  assert.equal(called, 0);
  const run = (f: () => Promise<Response>) => runLudoReview(g, { url: 'http://svc', fetchFn: f as unknown as typeof fetch });
  assert.deepEqual(await run(async () => json(422, { ok: false, reason: 'illegal_action' })), { status: 422, body: { error: 'illegal_action' } });
  assert.deepEqual(await run(async () => json(429, {})), { status: 429, body: { error: 'busy', retry: true } });
  assert.deepEqual(await run(async () => json(500, { reason: 'boom' })), { status: 502, body: { error: 'boom' } });
  assert.deepEqual(await run(async () => { throw new TypeError('fetch failed'); }), { status: 502, body: { error: 'unreachable' } });
  assert.deepEqual(await run(async () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; }), { status: 504, body: { error: 'timeout' } });
});

test('a ludo review is given longer than a chess one (it plays thousands of imaginary games)', () => {
  assert.ok(LUDO_REVIEW_TIMEOUT_MS > REVIEW_TIMEOUT_MS);
  assert.match(readFileSync(new URL('../src/lib/gaas/review.ts', import.meta.url), 'utf8'), /\{ timeoutMs: LUDO_REVIEW_TIMEOUT_MS, \.\.\.opts \}/);
});

test('the ludo route needs an API key, stores nothing, and the review module reads only the ludo package, never the ludo server code (wiring)', () => {
  const route = readFileSync(new URL('../src/app/v1/review/ludo/route.ts', import.meta.url), 'utf8');
  assert.match(route, /withApiKey\(req/);
  assert.match(route, /runLudoReview\(body\)/);
  assert.doesNotMatch(route, /supabase|saveGameRecord|dispatchWebhook/);
  const mod = readFileSync(new URL('../src/lib/gaas/review.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(mod, /lib\/games\/ludo|games\/ludo\//);
});
