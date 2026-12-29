import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyReady, applyShot, buildMatchRecord, createMatch, DEFAULT_CONFIG, suggestedAim } from '@beta-gamer/archery';
import type { ArcheryAction, ArcheryState } from '@beta-gamer/archery';
import { MAX_ARCHERY_ACTIONS, REVIEW_TIMEOUT_MS, parseArcheryReviewInput, runArcheryReview } from '../src/lib/gaas/review';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const SETUP = { players: ['alice', 'bob'] as [string, string], seed: 99, nowMs: 0, config: { ends: 1 } };
function match(): ArcheryAction[] {
  const c = createMatch(SETUP.players, { seed: SETUP.seed, nowMs: 0, config: SETUP.config }) as { ok: true; state: ArcheryState };
  let st = c.state; const moves: ArcheryAction[] = []; let k = 1;
  while (st.phase !== 'resolved') {
    const pid = st.players[st.turn]; let now = st.phaseSince + 2500;
    st = (applyReady(st, pid, now) as { state: ArcheryState }).state; moves.push({ type: 'ready', playerId: pid, nowMs: now });
    const a = suggestedAim(st.scene, 'recurve', 'wood', 0.9)!;
    const input = { bowId: 'recurve', arrowId: 'wood', draw: 0.9, holdMs: 1200, yawDeg: a.yawDeg, pitchDeg: a.pitchDeg };
    now += 1300; const secretSeed = 1000 * k++;
    st = (applyShot(st, pid, input, { nowMs: now, secretSeed }) as { state: ArcheryState }).state; moves.push({ type: 'shot', playerId: pid, nowMs: now, secretSeed, input });
  }
  return moves;
}
const MOVES = match();

test('a record or a setup with moves is replayed here and sent on as a checked record with the config resolved', () => {
  const a = parseArcheryReviewInput({ setup: SETUP, moves: MOVES });
  assert.ok(a.ok);
  assert.deepEqual(a.record.moves, MOVES);
  assert.deepEqual(a.record.setup, { players: ['alice', 'bob'], seed: 99, nowMs: 0, config: { ...DEFAULT_CONFIG, ends: 1 } });
  const built = buildMatchRecord(SETUP, MOVES);
  assert.ok(built.ok);
  const b = parseArcheryReviewInput({ record: { ...built.record, snapshot: 'lies' } });
  assert.deepEqual(b, a); // only setup and moves are read from a record
  assert.deepEqual(parseArcheryReviewInput({ record: { setup: SETUP, moves: MOVES }, moves: [] }), a); // record wins
});

test('an illegal match is refused with the first bad action; so are a bad setup, junk, empty and too long', () => {
  assert.deepEqual(parseArcheryReviewInput({ setup: SETUP, moves: [{ type: 'ready', playerId: 'alice', nowMs: 10 }] }), { ok: false, error: 'record is not a legal archery match (too_early at action 0)' });
  assert.deepEqual(parseArcheryReviewInput({ setup: SETUP, moves: [{ type: 'dance' }] }), { ok: false, error: 'record is not a legal archery match (bad_action at action 0)' });
  assert.equal(parseArcheryReviewInput({ setup: { players: ['a', 'a'], seed: 1, nowMs: 0 }, moves: MOVES }).ok, false);
  assert.match((parseArcheryReviewInput({ setup: { players: ['a', 'a'], seed: 1, nowMs: 0 }, moves: MOVES }) as { error: string }).error, /^setup is not valid/);
  for (const junk of [null, undefined, 5, 'x', [], {}, { moves: [] }, { setup: SETUP }, { setup: SETUP, moves: 'x' }, { setup: SETUP, moves: [null] }, { setup: SETUP, moves: [1] }, { record: 5 }, { record: {} }]) assert.equal(parseArcheryReviewInput(junk).ok, false, JSON.stringify(junk));
  assert.deepEqual(parseArcheryReviewInput({ setup: SETUP, moves: [] }), { ok: false, error: 'moves is empty' });
  assert.deepEqual(parseArcheryReviewInput({ setup: SETUP, moves: new Array(MAX_ARCHERY_ACTIONS + 1).fill({ type: 'leave', playerId: 'alice' }) }), { ok: false, error: `a match over ${MAX_ARCHERY_ACTIONS} actions is not reviewed` });
});

test('a good request goes to the service as POST /analysis/archery with the checked record, and its report comes back as 200', async () => {
  let seen: { url: string; body: any; method?: string } | null = null;
  const fetchFn = (async (url: string, init: RequestInit) => { seen = { url, body: JSON.parse(String(init.body)), method: init.method }; return json(200, { game: 'archery', shots: [] }); }) as unknown as typeof fetch;
  const r = await runArcheryReview({ setup: SETUP, moves: MOVES }, { url: 'http://svc:4100', fetchFn });
  assert.deepEqual(r, { status: 200, body: { game: 'archery', shots: [] } });
  assert.equal(seen!.url, 'http://svc:4100/analysis/archery');
  assert.equal(seen!.method, 'POST');
  assert.deepEqual(seen!.body, { record: { setup: { players: ['alice', 'bob'], seed: 99, nowMs: 0, config: { ...DEFAULT_CONFIG, ends: 1 } }, moves: MOVES } });
});

test('bad input is a 400 and never reaches the service; no service configured is a 503; the service\'s answers map as for the other games', async () => {
  let called = 0;
  const fetchFn = (async () => { called++; return json(200, {}); }) as unknown as typeof fetch;
  assert.equal((await runArcheryReview({ setup: SETUP, moves: [] }, { url: 'http://svc', fetchFn })).status, 400);
  assert.deepEqual(await runArcheryReview({ setup: SETUP, moves: MOVES }, { url: null, fetchFn }), { status: 503, body: { error: 'reviews_not_enabled' } });
  assert.equal(called, 0);
  const run = (f: () => Promise<Response>) => runArcheryReview({ setup: SETUP, moves: MOVES }, { url: 'http://svc', fetchFn: f as unknown as typeof fetch });
  assert.deepEqual(await run(async () => json(422, { ok: false, reason: 'illegal_move' })), { status: 422, body: { error: 'illegal_move' } });
  assert.deepEqual(await run(async () => json(500, { reason: 'boom' })), { status: 502, body: { error: 'boom' } });
  assert.deepEqual(await run(async () => { throw new TypeError('fetch failed'); }), { status: 502, body: { error: 'unreachable' } });
  assert.deepEqual(await run(async () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; }), { status: 504, body: { error: 'timeout' } });
});

test('the route needs an API key and stores nothing, and the review module never reads the archery server code (wiring)', () => {
  assert.ok(REVIEW_TIMEOUT_MS > 0);
  const mod = readFileSync(new URL('../src/lib/gaas/review.ts', import.meta.url), 'utf8');
  assert.match(mod, /callService\('\/analysis\/archery'/);
  assert.doesNotMatch(mod, /lib\/games\/archery|games\/archery\//);
  const route = readFileSync(new URL('../src/app/v1/review/archery/route.ts', import.meta.url), 'utf8');
  assert.match(route, /withApiKey\(req/);
  assert.match(route, /runArcheryReview\(body\)/);
  assert.doesNotMatch(route, /supabase|saveGameRecord|dispatchWebhook/);
});
