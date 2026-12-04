import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState, applyRoll, applyMove, removePlayer } from '../src/engine';
import { LUDO_RULES, LUDO_RULES_CLASSIC } from '../src/rules';
import { LEGACY_ERROR_TEXT, fromWire, toWire } from '../src/wire';
import type { Applied, LudoRejection, LudoRules, LudoState } from '../src/types';
import { LudoEngine } from '../reference/LudoEngine';
import { LUDO_RULES as REF_RULES } from '../reference/rules';
import { buildState } from './helpers/build-state';
import { forceRoll } from './helpers/reference';

type Ok = Extract<Applied, { ok: true }>;
const ok = (a: Applied): Ok => { assert.equal(a.ok, true, JSON.stringify(a)); return a as Ok; };
const roll = (s: LudoState, id: string, dice: number, r: LudoRules = LUDO_RULES) => ok(applyRoll(s, { playerId: id, dice }, r));
const move = (s: LudoState, id: string, tokenId: string, r: LudoRules = LUDO_RULES) => ok(applyMove(s, { playerId: id, tokenId }, r));
const jsonRoundTrip = <T>(v: T): T => JSON.parse(JSON.stringify(v));

// ── toWire ──────────────────────────────────────────────────────────────────
test('toWire: JSON scenario - fresh state has the legacy keys, no lastEvent, round trip identical', () => {
  const w = toWire(initialState(['p0', 'p1']));
  assert.deepEqual(
    Object.keys(w),
    ['players', 'currentTurn', 'dice', 'rolled', 'consecutiveSixes', 'movableTokens', 'gameOver', 'winners'],
  );
  assert.equal('lastEvent' in w, false);
  assert.deepEqual(jsonRoundTrip(w), w);
  assert.deepEqual(w.movableTokens, []);
});

test('toWire equals the original engine getState() for a fresh game', () => {
  const ref = new LudoEngine(REF_RULES, ['p0', 'p1', 'p2']);
  assert.deepEqual(toWire(initialState(['p0', 'p1', 'p2'])), ref.getState());
});

test('toWire: rank is omitted when unset and present when set', () => {
  const s = buildState(['red', 'blue'], { 0: [57, 57, 57, 56] });
  assert.equal('rank' in toWire(s).players[0], false);
  const r = roll(s, 'p0', 1);
  const m = move(r.state, 'p0', 'red_3');
  const w = toWire(m.state, { events: m.events });
  assert.equal(w.players[0].rank, 1);
  assert.equal(w.players[1].rank, 2);
  assert.equal('rank' in toWire(initialState(['a'])).players[0], false);
});

test('toWire: movableTokens is derived, empty with no die, and follows opts.rules', () => {
  const s = buildState(['red', 'blue'], { 0: [5], 1: [9, 9] }, { dice: 4 });
  assert.deepEqual(toWire(s).movableTokens, ['red_0']); // the other three are in base and need a six
  // stackBlocksPath on: the blue stack at 9 blocks the landing cell 5 + 4
  assert.deepEqual(toWire(s, { rules: LUDO_RULES_CLASSIC }).movableTokens, []);
  assert.deepEqual(toWire(buildState(['red', 'blue'], { 0: [5] })).movableTokens, []);
});

test('toWire never aliases its input', () => {
  const s = buildState(['red', 'blue'], { 0: [5] });
  const w = toWire(s);
  w.players[0].tokens[0].position = 30;
  w.winners.push('x');
  assert.equal(s.players[0].tokens[0].position, 5);
  assert.equal(s.winners.length, 0);
});

// ── lastEvent derivation (plan 4.6) ─────────────────────────────────────────
test('lastEvent after a roll is the rolled event, also on an auto-pass', () => {
  const s = buildState(['red', 'blue'], { 0: [57, 57, 57, 55] });
  const r = roll(s, 'p0', 6); // A1: no token can move, the turn passes
  const w = toWire(r.state, { events: r.events });
  assert.deepEqual(w.lastEvent, { type: 'rolled', playerId: 'p0', dice: 6 });
  assert.equal(w.dice, null);
  assert.equal(w.currentTurn, 1);
});

test('lastEvent after a three-sixes forfeit is the rolled event, state.dice is null', () => {
  const s = buildState(['red', 'blue'], { 0: [5] }, { consecutiveSixes: 2 });
  const r = roll(s, 'p0', 6);
  const w = toWire(r.state, { events: r.events });
  assert.equal(w.dice, null);
  assert.deepEqual(w.lastEvent, { type: 'rolled', playerId: 'p0', dice: 6 });
  assert.equal(r.events[r.events.length - 1].type, 'turn_passed');
});

test('turn_passed is never put in lastEvent', () => {
  const s = buildState(['red', 'blue'], { 0: [5] }, { dice: 2 });
  const m = move(s, 'p0', 'red_0'); // quiet move: turn passes, turn_passed(move_done) emitted
  assert.equal(m.events[m.events.length - 1].type, 'turn_passed');
  assert.equal(toWire(m.state, { events: m.events }).lastEvent!.type, 'moved');
  assert.equal(toWire(m.state, { events: [{ type: 'turn_passed', from: 0, to: 1, reason: 'move_done' }] }).lastEvent, undefined);
});

test('lastEvent precedence after a move: finished beats captured beats stacked beats moved', () => {
  // moved
  let s = buildState(['red', 'blue'], { 0: [5] }, { dice: 2 });
  let m = move(s, 'p0', 'red_0');
  assert.equal(toWire(m.state, { events: m.events }).lastEvent!.type, 'moved');
  // stacked (CLASSIC)
  s = buildState(['red', 'blue'], { 0: [5, 9] }, { dice: 4 });
  m = move(s, 'p0', 'red_0', LUDO_RULES_CLASSIC);
  assert.deepEqual(toWire(m.state, { events: m.events }).lastEvent, { type: 'stacked', playerId: 'p0', tokenId: 'red_0', position: 9, stackSize: 2 });
  // captured beats stacked: mover stack lands on an opponent token? stack makes the zone safe, so build capture + no stack
  s = buildState(['red', 'blue'], { 0: [5], 1: [9] }, { dice: 4 });
  m = move(s, 'p0', 'red_0');
  assert.deepEqual(toWire(m.state, { events: m.events }).lastEvent, { type: 'captured', playerId: 'p0', tokenId: 'red_0', capturedTokenId: 'blue_0' });
  // finished beats everything
  s = buildState(['red', 'blue'], { 0: [57, 57, 57, 56] }, { dice: 1 });
  m = move(s, 'p0', 'red_3');
  assert.equal(toWire(m.state, { events: m.events }).lastEvent!.type, 'finished');
});

test('Q6: two captured tokens - events lists both, wire lastEvent names the last (players order, then token index)', () => {
  const s = buildState(['red', 'blue', 'yellow'], { 0: [5], 1: [9], 2: [9] }, { dice: 4 });
  const m = move(s, 'p0', 'red_0');
  const captured = m.events.filter(e => e.type === 'captured');
  assert.equal(captured.length, 2);
  assert.deepEqual(toWire(m.state, { events: m.events }).lastEvent, { type: 'captured', playerId: 'p0', tokenId: 'red_0', capturedTokenId: 'yellow_0' });
});

test('lastEvent is absent (key not present) with no events, and the returned event is a copy', () => {
  const s = initialState(['a', 'b']);
  assert.equal('lastEvent' in toWire(s), false);
  assert.equal('lastEvent' in toWire(s, { events: [] }), false);
  const ev = { type: 'rolled' as const, playerId: 'a', dice: 3 };
  const w = toWire(s, { events: [ev] });
  w.lastEvent!.type = 'finished';
  assert.equal(ev.type, 'rolled');
});

test('removePlayer: lastEvent stays what it was (the caller passes the earlier events again)', () => {
  const s = buildState(['red', 'blue', 'yellow'], { 0: [5] }, { dice: 2 });
  const m = move(s, 'p0', 'red_0');
  const after = removePlayer(m.state, 'p1');
  assert.deepEqual(toWire(after, { events: m.events }).lastEvent, toWire(m.state, { events: m.events }).lastEvent);
});

// ── LEGACY_ERROR_TEXT: the strings the original returns ─────────────────────
test('LEGACY_ERROR_TEXT equals what the original engine returns for each rejection', () => {
  const ref = (setup: (e: LudoEngine) => void) => { const e = new LudoEngine(REF_RULES, ['p0', 'p1']); setup(e); return e; };
  assert.equal(forceRoll(ref(() => {}), 'p1', 3), LEGACY_ERROR_TEXT.not_your_turn);
  assert.equal(forceRoll(ref(() => {}), 'ghost', 3), LEGACY_ERROR_TEXT.not_your_turn);
  assert.equal(ref(() => {}).moveToken('p0', 'red_0'), LEGACY_ERROR_TEXT.roll_first);
  const e1 = ref(() => {});
  const r1 = forceRoll(e1, 'p0', 6);
  assert.ok(typeof r1 !== 'string');
  assert.equal(forceRoll(e1, 'p0', 6), LEGACY_ERROR_TEXT.already_rolled);
  assert.equal(e1.moveToken('p0', 'red_nope'), LEGACY_ERROR_TEXT.token_cannot_move);
  const e2 = ref(e => e.loadState(jsonRoundTrip({ ...toWire(buildState(['red', 'blue'], { 0: [57, 57, 57, 56] })), gameOver: true })));
  assert.equal(forceRoll(e2, 'p0', 1), LEGACY_ERROR_TEXT.game_over);
  assert.equal(e2.moveToken('p0', 'red_3'), LEGACY_ERROR_TEXT.game_over);
});

test('every package rejection (except bad_dice) has a legacy string, and the package reasons match', () => {
  const reasons: LudoRejection[] = ['game_over', 'not_your_turn', 'already_rolled', 'roll_first', 'token_cannot_move'];
  for (const r of reasons) assert.equal(typeof (LEGACY_ERROR_TEXT as Record<string, string>)[r], 'string');
  assert.equal('bad_dice' in LEGACY_ERROR_TEXT, false);
  const fresh = initialState(['p0', 'p1']);
  assert.deepEqual(applyRoll(fresh, { playerId: 'p1', dice: 3 }), { ok: false, reason: 'not_your_turn' });
  assert.deepEqual(applyMove(fresh, { playerId: 'p0', tokenId: 'red_0' }), { ok: false, reason: 'roll_first' });
});

// ── fromWire ────────────────────────────────────────────────────────────────
const validWire = () => jsonRoundTrip(toWire(buildState(['red', 'blue'], { 0: [5, 57], 1: [9] }, { dice: 4 })));

test('fromWire accepts everything toWire produces and returns the canonical state', () => {
  const s = buildState(['red', 'blue', 'yellow'], { 0: [5], 1: [9], 2: [57, 57, 57, 50] }, { dice: 3, consecutiveSixes: 1 });
  const r = fromWire(jsonRoundTrip(toWire(s, { events: [{ type: 'rolled', playerId: 'p0', dice: 3 }] })));
  assert.equal(r.ok, true);
  assert.deepEqual((r as { state: LudoState }).state, s);
});

test('fromWire accepts the original engine getState() output, mid-game and at game over', () => {
  const e = new LudoEngine(REF_RULES, ['p0', 'p1']);
  assert.equal(fromWire(e.getState()).ok, true);
  forceRoll(e, 'p0', 6);
  assert.equal(fromWire(e.getState()).ok, true);
  e.moveToken('p0', 'red_0');
  const r = fromWire(e.getState());
  assert.equal(r.ok, true);
  assert.equal('movableTokens' in (r as { state: object }).state, false);
  assert.equal('lastEvent' in (r as { state: object }).state, false);
  const over = new LudoEngine(REF_RULES, ['p0', 'p1']);
  over.loadState(jsonRoundTrip(toWire(buildState(['red', 'blue'], { 0: [57, 57, 57, 56] }, { dice: 1 }))));
  over.moveToken('p0', 'red_3');
  const overWire = over.getState();
  assert.equal(overWire.gameOver, true);
  assert.equal(fromWire(overWire).ok, true);
});

test('fromWire strips movableTokens and lastEvent and unknown keys, and never aliases the input', () => {
  const raw = validWire() as Record<string, any>;
  raw.extra = 1;
  raw.players[0].tokens[0].extra = 2;
  raw.lastEvent = { type: 'finished', playerId: 'p0', tokenId: 'red_0' };
  const r = fromWire(raw) as { ok: true; state: any };
  assert.equal(r.ok, true);
  for (const k of ['movableTokens', 'lastEvent', 'extra']) assert.equal(k in r.state, false, k);
  assert.equal('extra' in r.state.players[0].tokens[0], false);
  r.state.players[0].tokens[0].position = 40;
  r.state.winners.push('x');
  assert.equal(raw.players[0].tokens[0].position, 5);
  assert.equal(raw.winners.length, 0);
});

test('fromWire does not trust movableTokens: a lying list changes nothing', () => {
  const raw = validWire() as Record<string, any>;
  raw.movableTokens = ['blue_0', 'red_3'];
  const r = fromWire(raw) as { ok: true; state: LudoState };
  assert.equal(r.ok, true);
  assert.deepEqual(toWire(r.state).movableTokens, toWire(r.state, { rules: LUDO_RULES }).movableTokens);
  assert.equal(toWire(r.state).movableTokens.indexOf('blue_0'), -1);
});

const mutations: Array<[string, string, (w: any) => void]> = [
  ['not an object (null)', 'not_object', () => {}],
  ['players missing', 'bad_players', w => { delete w.players; }],
  ['players empty', 'bad_players', w => { w.players = []; }],
  ['five players', 'bad_players', w => { w.players = [0, 1, 2, 3, 4].map(() => w.players[0]); }],
  ['player id empty', 'bad_player_id', w => { w.players[0].id = ''; }],
  ['duplicate player id', 'duplicate_player_id', w => { w.players[1].id = 'p0'; }],
  ['unknown colour', 'bad_color', w => { w.players[0].color = 'purple'; }],
  ['duplicate colour', 'duplicate_color', w => { w.players[1].color = 'red'; }],
  ['tokens not an array', 'bad_tokens', w => { w.players[0].tokens = 'x'; }],
  ['no tokens', 'bad_tokens', w => { w.players[0].tokens = []; }],
  ['unequal token counts', 'bad_tokens', w => { w.players[0].tokens.pop(); }],
  ['token colour differs from player', 'bad_token_color', w => { w.players[0].tokens[1].color = 'blue'; }],
  ['wrong token id', 'bad_token_id', w => { w.players[0].tokens[1].id = 'red_9'; }],
  ['wrong token index', 'bad_token_id', w => { w.players[0].tokens[1].index = 3; }],
  ['position -2', 'bad_position', w => { w.players[0].tokens[0].position = -2; }],
  ['position 58', 'bad_position', w => { w.players[0].tokens[0].position = 58; }],
  ['fractional position', 'bad_position', w => { w.players[0].tokens[0].position = 2.5; }],
  ['position as string', 'bad_position', w => { w.players[0].tokens[0].position = '5'; }],
  ['finished not boolean', 'bad_finished', w => { w.players[0].tokens[0].finished = 0; }],
  ['finished at 57 is false', 'finished_mismatch', w => { w.players[0].tokens[1].finished = false; }],
  ['finished true off 57', 'finished_mismatch', w => { w.players[0].tokens[0].finished = true; }],
  ['rank 0', 'bad_rank', w => { w.players[0].rank = 0; }],
  ['duplicate rank', 'duplicate_rank', w => { w.players[0].rank = 1; w.players[1].rank = 1; }],
  ['currentTurn out of range', 'bad_current_turn', w => { w.currentTurn = 2; }],
  ['currentTurn negative', 'bad_current_turn', w => { w.currentTurn = -1; }],
  ['dice 7', 'bad_dice', w => { w.dice = 7; }],
  ['dice 0', 'bad_dice', w => { w.dice = 0; }],
  ['dice undefined', 'bad_dice', w => { w.dice = undefined; }],
  ['rolled not boolean', 'bad_rolled', w => { w.rolled = 'yes'; }],
  ['rolled without a die', 'dice_rolled_mismatch', w => { w.dice = null; }],
  ['die without rolled', 'dice_rolled_mismatch', w => { w.rolled = false; }],
  ['consecutiveSixes negative', 'bad_consecutive_sixes', w => { w.consecutiveSixes = -1; }],
  ['consecutiveSixes fractional', 'bad_consecutive_sixes', w => { w.consecutiveSixes = 1.5; }],
  ['gameOver not boolean', 'bad_game_over', w => { w.gameOver = 1; }],
  ['winners not an array', 'bad_winners', w => { w.winners = 'p0'; }],
  ['winners with a non-string', 'bad_winners', w => { w.winners = [1]; }],
  ['winners with a duplicate', 'bad_winners', w => { w.winners = ['p0', 'p0']; }],
];
for (const [name, reason, mutate] of mutations) {
  test(`fromWire rejects: ${name}`, () => {
    if (reason === 'not_object') {
      for (const bad of [null, undefined, 5, 'x', [], true]) assert.deepEqual(fromWire(bad), { ok: false, reason });
      return;
    }
    const w = validWire();
    mutate(w);
    assert.deepEqual(fromWire(w), { ok: false, reason });
  });
}

test('fromWire accepts a finished player who is in winners but no longer in players (removed after finishing)', () => {
  const w = validWire() as Record<string, any>;
  w.winners = ['ghost'];
  assert.equal(fromWire(w).ok, true);
});

test('fromWire accepts a single remaining player and 1 to 4 players', () => {
  for (const n of [1, 2, 3, 4]) {
    const ids = ['a', 'b', 'c', 'd'].slice(0, n);
    assert.equal(fromWire(jsonRoundTrip(toWire(initialState(ids)))).ok, true, String(n));
  }
});
