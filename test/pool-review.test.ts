import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildMatchRecord, DEFAULT_CONFIG, initialState, simulateShot } from '@beta-gamer/pool';
import type { PoolAction, PoolState } from '@beta-gamer/pool';
import { MAX_POOL_ACTIONS, MAX_POOL_RANDOM_SHOTS, POOL_REVIEW_TIMEOUT_MS, REVIEW_TIMEOUT_MS, parsePoolReviewInput, runPoolReview } from '../src/lib/gaas/review';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
function game(n: number): PoolAction[] {
  let st: PoolState = initialState(); const out: PoolAction[] = [];
  for (let i = 0; i < n && !st.gameOver; i++) {
    const a: PoolAction = { type: 'shot', player: st.turn, power: 20 + ((i * 17) % 50), rotation: -3 + i * 0.9 };
    out.push(a);
    const r = simulateShot(st, { power: (a as { power: number }).power, rotation: (a as { rotation: number }).rotation });
    if (r.ok) st = r.state;
  }
  return out;
}
const GAME = game(5);

test('actions are replayed here and sent on as a checked record with the config resolved', () => {
  const p = parsePoolReviewInput({ moves: GAME });
  assert.ok(p.ok);
  assert.deepEqual(p.record.moves, GAME);
  assert.deepEqual(p.record.setup.config, DEFAULT_CONFIG);
  assert.equal(p.randomShots, undefined);
  const c = parsePoolReviewInput({ moves: GAME, config: { maxAutoShots: 2, afkTimeoutMs: 1e12 } });
  assert.ok(c.ok);
  assert.equal(c.record.setup.config.maxAutoShots, 2);
  assert.ok(c.record.setup.config.afkTimeoutMs < 1e12); // the package bounds the tenant's config
});

test('a match record brings its own setup, and the sent snapshot is never read', () => {
  const built = buildMatchRecord({ config: { maxAutoShots: 1 } }, GAME);
  assert.ok(built.ok);
  const p = parsePoolReviewInput({ record: { ...built.record, snapshot: 'lies' }, moves: [] });
  assert.ok(p.ok);
  assert.equal(p.record.setup.config.maxAutoShots, 1);
  assert.deepEqual(p.record.moves, GAME); // record wins over moves
});

test('randomShots is bounded to what the service accepts, and ignored when not a number', () => {
  assert.equal((parsePoolReviewInput({ moves: GAME, randomShots: -3 }) as { randomShots: number }).randomShots, 0);
  assert.equal((parsePoolReviewInput({ moves: GAME, randomShots: 1e9 }) as { randomShots: number }).randomShots, MAX_POOL_RANDOM_SHOTS);
  assert.equal((parsePoolReviewInput({ moves: GAME, randomShots: 40.4 }) as { randomShots: number }).randomShots, 40);
  assert.equal((parsePoolReviewInput({ moves: GAME, randomShots: 'many' }) as { randomShots?: number }).randomShots, undefined);
});

test('an illegal match is refused with the first bad action; so are junk, empty and too long', () => {
  assert.deepEqual(parsePoolReviewInput({ moves: [{ type: 'shot', player: 1, power: 30, rotation: 0 }] }), { ok: false, error: 'record is not a legal pool match (not_your_turn at action 0)' });
  assert.deepEqual(parsePoolReviewInput({ moves: [{ type: 'dance' }] }), { ok: false, error: 'record is not a legal pool match (bad_action at action 0)' });
  assert.equal(parsePoolReviewInput({ moves: [...GAME, { type: 'resign', player: 0 }, GAME[0]] }).ok, false); // a shot after the match ended
  for (const junk of [null, undefined, 5, 'x', [], {}, { moves: 'x' }, { moves: [1] }, { moves: [null] }, { record: 5 }, { record: {} }]) assert.equal(parsePoolReviewInput(junk).ok, false, JSON.stringify(junk));
  assert.deepEqual(parsePoolReviewInput({ moves: [] }), { ok: false, error: 'moves is empty' });
  assert.deepEqual(parsePoolReviewInput({ moves: new Array(MAX_POOL_ACTIONS + 1).fill({ type: 'afk' }) }), { ok: false, error: `a match over ${MAX_POOL_ACTIONS} actions is not reviewed` });
});

test('a good request goes to the service as POST /analysis/pool with the checked record, and its report comes back as 200', async () => {
  let seen: { url: string; body: any; method?: string } | null = null;
  const fetchFn = (async (url: string, init: RequestInit) => { seen = { url, body: JSON.parse(String(init.body)), method: init.method }; return json(200, { game: 'pool', shots: [] }); }) as unknown as typeof fetch;
  const r = await runPoolReview({ moves: GAME, randomShots: 30 }, { url: 'http://svc:4100', fetchFn });
  assert.deepEqual(r, { status: 200, body: { game: 'pool', shots: [] } });
  assert.equal(seen!.url, 'http://svc:4100/analysis/pool');
  assert.equal(seen!.method, 'POST');
  assert.deepEqual(seen!.body, { record: { setup: { config: DEFAULT_CONFIG }, moves: GAME }, randomShots: 30 });
});

test('bad input is a 400 and never reaches the service; no service configured is a 503; the service\'s answers map as for the other games', async () => {
  let called = 0;
  const fetchFn = (async () => { called++; return json(200, {}); }) as unknown as typeof fetch;
  assert.equal((await runPoolReview({ moves: [] }, { url: 'http://svc', fetchFn })).status, 400);
  assert.deepEqual(await runPoolReview({ moves: GAME }, { url: null, fetchFn }), { status: 503, body: { error: 'reviews_not_enabled' } });
  assert.equal(called, 0);
  const run = (f: () => Promise<Response>) => runPoolReview({ moves: GAME }, { url: 'http://svc', fetchFn: f as unknown as typeof fetch });
  assert.deepEqual(await run(async () => json(422, { ok: false, reason: 'illegal_move' })), { status: 422, body: { error: 'illegal_move' } });
  assert.deepEqual(await run(async () => json(429, {})), { status: 429, body: { error: 'busy', retry: true } });
  assert.deepEqual(await run(async () => json(500, { reason: 'boom' })), { status: 502, body: { error: 'boom' } });
  assert.deepEqual(await run(async () => { throw new TypeError('fetch failed'); }), { status: 502, body: { error: 'unreachable' } });
  assert.deepEqual(await run(async () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; }), { status: 504, body: { error: 'timeout' } });
});

test('a pool review is given longer than a chess one, and the route needs an API key and stores nothing (wiring)', () => {
  assert.ok(POOL_REVIEW_TIMEOUT_MS > REVIEW_TIMEOUT_MS);
  const mod = readFileSync(new URL('../src/lib/gaas/review.ts', import.meta.url), 'utf8');
  assert.match(mod, /\{ timeoutMs: POOL_REVIEW_TIMEOUT_MS, \.\.\.opts \}/);
  assert.match(mod, /callService\('\/analysis\/pool'/);
  assert.doesNotMatch(mod, /lib\/games\/pool|games\/pool\//);
  const route = readFileSync(new URL('../src/app/v1/review/pool/route.ts', import.meta.url), 'utf8');
  assert.match(route, /withApiKey\(req/);
  assert.match(route, /runPoolReview\(body\)/);
  assert.doesNotMatch(route, /supabase|saveGameRecord|dispatchWebhook/);
});
