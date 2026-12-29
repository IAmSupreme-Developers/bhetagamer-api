import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyDraw, applyPlay, CHKOBE_RULES, declareCheck, drawPlan, legalPlays } from '@beta-gamer/chkobe';
import type { Card, ChkobeAction, ChkobeReveal, ChkobeTable } from '@beta-gamer/chkobe';
import { CHKOBE_REVIEW_TIMEOUT_MS, MAX_CHKOBE_ACTIONS, MAX_CHKOBE_ROLLOUTS, MIN_CHKOBE_ROLLOUTS, REVIEW_TIMEOUT_MS, parseChkobeReviewInput, runChkobeReview } from '../src/lib/gaas/review';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const SUITS = ['hearts', 'diamonds', 'spades', 'clubs'] as const;
const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const DECK: Card[] = [...SUITS.flatMap((s) => RANKS.map((r) => ({ id: `${r}_${s}`, rank: r, suit: s, isJoker: false }) as Card)), { id: 'JOKER_red', rank: 'JOKER', suit: 'red', isJoker: true } as Card, { id: 'JOKER_black', rank: 'JOKER', suit: 'black', isJoker: true } as Card];

/** A short match of two players, the first legal card each time, with the cards the server would keep. */
function match(turns = 14) {
  const order = DECK.slice().reverse(); // a fixed deck: the same match every time
  const hands: Record<string, Card[]> = { p1: [], p2: [] };
  for (let i = 0; i < 7; i++) for (const id of ['p1', 'p2']) hands[id]!.push(order.pop()!);
  let starter: Card;
  do { starter = order.pop()!; } while (starter.isJoker || starter.rank in CHKOBE_RULES.specialCards);
  let table: ChkobeTable = { discardPile: [starter], deckCount: order.length, currentTurn: 0, activeSuit: null, pendingPickup: null, finishedPlayers: [], gameOver: false, winners: [], players: ['p1', 'p2'].map((id) => ({ id, handCount: 7, declaredCheck: false })) };
  const setup = { table: JSON.parse(JSON.stringify(table)) as ChkobeTable, groups: [['p1'], ['p2']], rules: CHKOBE_RULES };
  const reveal: ChkobeReveal = { dealt: JSON.parse(JSON.stringify(hands)), drawn: [] };
  const moves: ChkobeAction[] = [];
  for (let t = 0; t < turns && !table.gameOver; t++) {
    const id = table.players[table.currentTurn]!.id;
    const legal = legalPlays(table, hands[id]!, id, CHKOBE_RULES);
    if (legal.length) {
      const card = legal[0]!;
      const suit = card.rank === 'J' ? 'hearts' : undefined;
      table = (applyPlay(table, { playerId: id, card, declaredSuit: suit }, CHKOBE_RULES, { groups: setup.groups }) as { ok: true; table: ChkobeTable }).table;
      hands[id] = hands[id]!.filter((c) => c.id !== card.id);
      moves.push({ type: 'play', playerId: id, card, ...(suit ? { declaredSuit: suit } : {}) });
      if (!table.gameOver && hands[id]!.length === 1) { table = (declareCheck(table, id) as { ok: true; table: ChkobeTable }).table; moves.push({ type: 'check', playerId: id }); }
    } else {
      const plan = drawPlan(table, id, CHKOBE_RULES) as { ok: true; count: number };
      const taken = Array.from({ length: plan.count }, () => order.pop()!);
      hands[id] = hands[id]!.concat(taken);
      reveal.drawn.push({ at: moves.length, playerId: id, cards: JSON.parse(JSON.stringify(taken)) });
      table = (applyDraw(table, id, taken.length, CHKOBE_RULES, { deckCount: order.length }) as { ok: true; table: ChkobeTable }).table;
      moves.push({ type: 'draw', playerId: id, count: taken.length, reshuffled: false, deckCount: order.length });
    }
  }
  return { setup, moves, reveal };
}
const M = match();

test('the match is replayed here, the cards are checked against it, and only the asked player\'s cards go on', () => {
  const p = parseChkobeReviewInput({ record: { setup: M.setup, moves: M.moves }, reveal: M.reveal, playerId: 'p1' });
  assert.ok(p.ok);
  assert.deepEqual(p.record.moves, M.moves);
  assert.equal(p.playerId, 'p1');
  assert.deepEqual(Object.keys(p.reveal.dealt), ['p1']);
  assert.ok(p.reveal.drawn.every((d) => d.playerId === 'p1'));
  assert.equal(JSON.stringify(p).includes(M.reveal.dealt.p2![0]!.id) && !JSON.stringify(p.record).includes(M.reveal.dealt.p2![0]!.id), false, 'the other player\'s hand is not in what is sent');
  assert.equal(p.rollouts, undefined);
});

test('the same review is asked for in the shapes a tenant may hold: the record with its own reveal, flat setup and moves, or a one-player reveal with no playerId', () => {
  const a = parseChkobeReviewInput({ record: { setup: M.setup, moves: M.moves, reveal: M.reveal }, playerId: 'p2' });
  const b = parseChkobeReviewInput({ setup: M.setup, moves: M.moves, reveal: M.reveal, playerId: 'p2' });
  assert.ok(a.ok && b.ok);
  assert.deepEqual(a, b);
  const only = { dealt: { p1: M.reveal.dealt.p1! }, drawn: M.reveal.drawn.filter((d) => d.playerId === 'p1') };
  const c = parseChkobeReviewInput({ record: { setup: M.setup, moves: M.moves }, reveal: only });
  assert.ok(c.ok && c.playerId === 'p1');
});

test('a reveal that does not fit the match is refused with the reason: an invented hand, a missing draw, the wrong deal', () => {
  const rec = { setup: M.setup, moves: M.moves };
  const swapped = JSON.parse(JSON.stringify(M.reveal)); const played = M.moves.find((m) => m.type === 'play' && m.playerId === 'p1') as Extract<ChkobeAction, { type: 'play' }>;
  swapped.dealt.p1 = swapped.dealt.p1.map((c: Card) => (c.id === played.card.id ? { id: 'A_spades', rank: 'A', suit: 'spades', isJoker: false } : c));
  const r1 = parseChkobeReviewInput({ record: rec, reveal: swapped, playerId: 'p1' });
  assert.ok(!r1.ok && /^the cards do not fit the match \((card_not_in_hand|duplicate_card)/.test(r1.error), JSON.stringify(r1));
  const short = JSON.parse(JSON.stringify(M.reveal)); short.dealt.p1.pop();
  assert.deepEqual(parseChkobeReviewInput({ record: rec, reveal: short, playerId: 'p1' }), { ok: false, error: 'the cards do not fit the match (wrong_hand_size)' });
  const missing = JSON.parse(JSON.stringify(M.reveal)); const k = missing.drawn.findIndex((d: any) => d.playerId === 'p1'); missing.drawn.splice(k, 1);
  const r3 = parseChkobeReviewInput({ record: rec, reveal: missing, playerId: 'p1' });
  assert.ok(!r3.ok && /missing_draw at action \d+/.test(r3.error));
});

test('whose choices: needed when the reveal holds two players, and the player must be in it', () => {
  assert.deepEqual(parseChkobeReviewInput({ record: { setup: M.setup, moves: M.moves }, reveal: M.reveal }), { ok: false, error: 'say whose choices to review (playerId)' });
  assert.deepEqual(parseChkobeReviewInput({ record: { setup: M.setup, moves: M.moves }, reveal: M.reveal, playerId: 'zed' }), { ok: false, error: 'the reveal has no cards for that player' });
});

test('an illegal match is refused with the first bad action; so are junk, no reveal, empty and too long', () => {
  const bad = parseChkobeReviewInput({ record: { setup: M.setup, moves: [{ type: 'play', playerId: 'p2', card: M.reveal.dealt.p2![0] }] }, reveal: M.reveal, playerId: 'p1' });
  assert.deepEqual(bad, { ok: false, error: 'record is not a legal chkobe match (not_your_turn at action 0)' });
  for (const junk of [null, undefined, 5, 'x', [], {}, { record: 5 }, { record: {} }, { setup: M.setup }, { record: { setup: M.setup, moves: 'x' }, reveal: M.reveal }, { record: { setup: M.setup, moves: [null] }, reveal: M.reveal }]) assert.equal(parseChkobeReviewInput(junk).ok, false, JSON.stringify(junk));
  assert.match((parseChkobeReviewInput({ record: { setup: M.setup, moves: M.moves } }) as { error: string }).error, /^reveal is missing/);
  assert.deepEqual(parseChkobeReviewInput({ record: { setup: M.setup, moves: [] }, reveal: M.reveal, playerId: 'p1' }), { ok: false, error: 'moves is empty' });
  assert.deepEqual(parseChkobeReviewInput({ record: { setup: M.setup, moves: new Array(MAX_CHKOBE_ACTIONS + 1).fill({ type: 'check', playerId: 'p1' }) }, reveal: M.reveal, playerId: 'p1' }), { ok: false, error: `a match over ${MAX_CHKOBE_ACTIONS} actions is not reviewed` });
});

test('rollouts are bounded to what the service accepts, and ignored when not a number', () => {
  const base = { record: { setup: M.setup, moves: M.moves }, reveal: M.reveal, playerId: 'p1' };
  assert.equal((parseChkobeReviewInput({ ...base, rollouts: 1 }) as { rollouts: number }).rollouts, MIN_CHKOBE_ROLLOUTS);
  assert.equal((parseChkobeReviewInput({ ...base, rollouts: 1e9 }) as { rollouts: number }).rollouts, MAX_CHKOBE_ROLLOUTS);
  assert.equal((parseChkobeReviewInput({ ...base, rollouts: 40.4 }) as { rollouts: number }).rollouts, 40);
  assert.equal((parseChkobeReviewInput({ ...base, rollouts: 'lots' }) as { rollouts?: number }).rollouts, undefined);
});

test('a good request goes to the service as POST /analysis/chkobe with the checked record and only that player\'s cards, and its report comes back as 200', async () => {
  let seen: { url: string; body: any; method?: string } | null = null;
  const fetchFn = (async (url: string, init: RequestInit) => { seen = { url, body: JSON.parse(String(init.body)), method: init.method }; return json(200, { game: 'chkobe', choices: [] }); }) as unknown as typeof fetch;
  const r = await runChkobeReview({ record: { setup: M.setup, moves: M.moves }, reveal: M.reveal, playerId: 'p2', rollouts: 40 }, { url: 'http://svc:4100', fetchFn });
  assert.deepEqual(r, { status: 200, body: { game: 'chkobe', choices: [] } });
  assert.equal(seen!.url, 'http://svc:4100/analysis/chkobe');
  assert.equal(seen!.method, 'POST');
  assert.deepEqual(Object.keys(seen!.body).sort(), ['playerId', 'record', 'reveal', 'rollouts']);
  assert.deepEqual(Object.keys(seen!.body.reveal.dealt), ['p2']);
  assert.equal(seen!.body.playerId, 'p2');
  assert.equal(JSON.stringify(seen!.body.reveal).includes(M.reveal.dealt.p1![0]!.id), false, 'p1\'s dealt card is nowhere in what the service gets as the reveal');
});

test('bad input is a 400 and never reaches the service; no service configured is a 503; the service\'s answers map as for the other games', async () => {
  let called = 0;
  const fetchFn = (async () => { called++; return json(200, {}); }) as unknown as typeof fetch;
  assert.equal((await runChkobeReview({ record: { setup: M.setup, moves: [] }, reveal: M.reveal, playerId: 'p1' }, { url: 'http://svc', fetchFn })).status, 400);
  const body = { record: { setup: M.setup, moves: M.moves }, reveal: M.reveal, playerId: 'p1' };
  assert.deepEqual(await runChkobeReview(body, { url: null, fetchFn }), { status: 503, body: { error: 'reviews_not_enabled' } });
  assert.equal(called, 0);
  const run = (f: () => Promise<Response>) => runChkobeReview(body, { url: 'http://svc', fetchFn: f as unknown as typeof fetch });
  assert.deepEqual(await run(async () => json(422, { ok: false, reason: 'bad_reveal' })), { status: 422, body: { error: 'bad_reveal' } });
  assert.deepEqual(await run(async () => json(429, {})), { status: 429, body: { error: 'busy', retry: true } });
  assert.deepEqual(await run(async () => json(500, { reason: 'boom' })), { status: 502, body: { error: 'boom' } });
  assert.deepEqual(await run(async () => { throw new TypeError('fetch failed'); }), { status: 502, body: { error: 'unreachable' } });
  assert.deepEqual(await run(async () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e; }), { status: 504, body: { error: 'timeout' } });
});

test('a chkobe review is given longer than a chess one, and the route needs an API key and stores nothing (wiring)', () => {
  assert.ok(CHKOBE_REVIEW_TIMEOUT_MS > REVIEW_TIMEOUT_MS);
  const mod = readFileSync(new URL('../src/lib/gaas/review.ts', import.meta.url), 'utf8');
  assert.match(mod, /\{ timeoutMs: CHKOBE_REVIEW_TIMEOUT_MS, \.\.\.opts \}/);
  assert.match(mod, /'\/analysis\/chkobe'/);
  assert.doesNotMatch(mod, /lib\/games\/chkobe|games\/chkobe\//);
  const route = readFileSync(new URL('../src/app/v1/review/chkobe/route.ts', import.meta.url), 'utf8');
  assert.match(route, /withApiKey\(req/);
  assert.match(route, /runChkobeReview\(body\)/);
  assert.doesNotMatch(route, /supabase|saveGameRecord|dispatchWebhook/);
});
