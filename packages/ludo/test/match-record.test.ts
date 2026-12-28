import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyMove, applyRoll, buildMatchRecord, initialState, legalTokenMoves, removePlayer, resolveRules, RULES_VERSION } from '../src/index';
import type { LudoAction, LudoRules, LudoState } from '../src/index';
import { LUDO_RULES_CLASSIC, LUDO_RULES_FAST } from '../src/rules';
import { mulberry32 } from './helpers/reference';

const IDS = ['a', 'b', 'c', 'd'];

/** A seeded random game with injected dice. Players are removed now and then (an AFK forfeit). Returns every action and the end state. */
function play(seed: number, n: number, rules: LudoRules, withRemovals: boolean): { actions: LudoAction[]; end: LudoState } {
  const rand = mulberry32(seed);
  let s = initialState(IDS.slice(0, n), undefined, rules);
  const actions: LudoAction[] = [];
  for (let step = 0; step < 6000 && !s.gameOver; step++) {
    const current = s.players[s.currentTurn]!;
    if (withRemovals && s.players.length > 2 && rand() < 0.002) {
      const victim = s.players[Math.floor(rand() * s.players.length)]!;
      s = removePlayer(s, victim.id);
      actions.push({ type: 'remove', playerId: victim.id });
      continue;
    }
    if (!s.rolled) {
      const dice = 1 + Math.floor(rand() * 6);
      const r = applyRoll(s, { playerId: current.id, dice }, rules);
      if (!r.ok) throw new Error(`generator: roll refused (${r.reason})`);
      s = r.state;
      actions.push({ type: 'roll', playerId: current.id, dice });
    } else {
      const movable = legalTokenMoves(s, rules);
      const tokenId = movable[Math.floor(rand() * movable.length)]!;
      const r = applyMove(s, { playerId: current.id, tokenId }, rules);
      if (!r.ok) throw new Error(`generator: move refused (${r.reason})`);
      s = r.state;
      actions.push({ type: 'move', playerId: current.id, tokenId });
    }
  }
  return { actions, end: s };
}

test('no actions is a fresh game, with the colours and the full rules filled in', () => {
  const out = buildMatchRecord({ players: ['a', 'b'] }, []);
  assert.ok(out.ok);
  assert.deepEqual(out.record.moves, []);
  assert.deepEqual(out.record.setup.players, ['a', 'b']);
  assert.deepEqual(out.record.setup.colors, ['red', 'blue']);
  assert.deepEqual(out.record.setup.rules, resolveRules({}));
  assert.deepEqual(out.record.snapshot, initialState(['a', 'b']));
  assert.equal(out.record.rulesVersion, RULES_VERSION);
});

test('a short game: the actions are kept as given and the snapshot is the state after them', () => {
  const out = buildMatchRecord({ players: ['a', 'b'] }, [
    { type: 'roll', playerId: 'a', dice: 6 },
    { type: 'move', playerId: 'a', tokenId: 'red_0' },
  ]);
  assert.ok(out.ok);
  assert.equal(out.record.snapshot.players[0]!.tokens[0]!.position, 0, 'a six brings a token out onto the start cell');
  assert.equal(out.record.snapshot.rolled, false);
});

test('a roll with no legal move passes the turn by itself, and a later roll by the next player is accepted', () => {
  const out = buildMatchRecord({ players: ['a', 'b'] }, [
    { type: 'roll', playerId: 'a', dice: 3 }, // nothing out of base: the turn passes
    { type: 'roll', playerId: 'b', dice: 2 },
  ]);
  assert.ok(out.ok);
  assert.equal(out.record.snapshot.currentTurn, 0);
});

test('an illegal action gives no record and says which: out of turn, move before roll, bad dice, bad action, token that cannot move', () => {
  const p = { players: ['a', 'b'] };
  assert.deepEqual(buildMatchRecord(p, [{ type: 'roll', playerId: 'b', dice: 1 }]), { ok: false, reason: 'not_your_turn', at: 0 });
  assert.deepEqual(buildMatchRecord(p, [{ type: 'move', playerId: 'a', tokenId: 'red_0' }]), { ok: false, reason: 'roll_first', at: 0 });
  assert.deepEqual(buildMatchRecord(p, [{ type: 'roll', playerId: 'a', dice: 7 }]), { ok: false, reason: 'bad_dice', at: 0 });
  assert.deepEqual(buildMatchRecord(p, [{ type: 'roll', playerId: 'a', dice: 6 }, { type: 'roll', playerId: 'a', dice: 6 }]), { ok: false, reason: 'already_rolled', at: 1 });
  assert.deepEqual(buildMatchRecord(p, [{ type: 'roll', playerId: 'a', dice: 6 }, { type: 'move', playerId: 'a', tokenId: 'blue_0' }]), { ok: false, reason: 'token_cannot_move', at: 1 });
  assert.deepEqual(buildMatchRecord(p, [null as never]), { ok: false, reason: 'bad_action', at: 0 });
  assert.deepEqual(buildMatchRecord(p, [{ type: 'jump', playerId: 'a' } as never]), { ok: false, reason: 'bad_action', at: 0 });
  assert.deepEqual(buildMatchRecord(p, [{ type: 'remove', playerId: 'zed' }]), { ok: false, reason: 'bad_action', at: 0 });
});

test('removing a player is recorded and replayed (an AFK forfeit)', () => {
  const out = buildMatchRecord({ players: ['a', 'b', 'c'] }, [{ type: 'remove', playerId: 'b' }]);
  assert.ok(out.ok);
  assert.deepEqual(out.record.snapshot.players.map((p) => p.id), ['a', 'c']);
  assert.deepEqual(out.record.setup.players, ['a', 'b', 'c'], 'the setup is the match as it started');
});

test('an action after the game is over is refused with game_over at the index just past the last', () => {
  const { actions, end } = play(7, 2, resolveRules({}), false);
  assert.ok(end.gameOver);
  const extra = buildMatchRecord({ players: ['a', 'b'] }, [...actions, { type: 'roll', playerId: 'a', dice: 1 }]);
  assert.deepEqual(extra, { ok: false, reason: 'game_over', at: actions.length });
  const removal = buildMatchRecord({ players: ['a', 'b'] }, [...actions, { type: 'remove', playerId: 'a' }]);
  assert.deepEqual(removal, { ok: false, reason: 'game_over', at: actions.length });
});

test('the input lists are not kept by reference, and the record survives JSON', () => {
  const setup = { players: ['a', 'b'] };
  const moves: LudoAction[] = [{ type: 'roll', playerId: 'a', dice: 6 }];
  const out = buildMatchRecord(setup, moves);
  assert.ok(out.ok);
  moves.push({ type: 'move', playerId: 'a', tokenId: 'red_0' });
  setup.players.push('c');
  assert.equal(out.record.moves.length, 1);
  assert.deepEqual(out.record.setup.players, ['a', 'b']);
  assert.deepEqual(JSON.parse(JSON.stringify(out.record)), out.record);
});

/**
 * 240 seeded random games (2, 3 and 4 players, three rule sets, some with removals), played to the end. The record built from the
 * actions must equal the state the game ended in, and replaying the recorded moves from the recorded setup must give it back.
 */
test('240 random games: the record equals the final state and replays to it', () => {
  const sets: Array<[string, LudoRules]> = [['default', resolveRules({})], ['classic', LUDO_RULES_CLASSIC], ['fast', LUDO_RULES_FAST]];
  let over = 0;
  let removals = 0;
  for (let seed = 1; seed <= 240; seed++) {
    const n = 2 + (seed % 3);
    const [name, rules] = sets[seed % 3]!;
    const { actions, end } = play(seed, n, rules, seed % 2 === 0);
    removals += actions.filter((a) => a.type === 'remove').length;
    const out = buildMatchRecord({ players: IDS.slice(0, n), rules }, actions);
    assert.ok(out.ok, `seed ${seed} (${name}, ${n} players): a legally played game must give a record`);
    if (!out.ok) return;
    assert.deepEqual(out.record.snapshot, end, `seed ${seed}: snapshot is the final state`);
    assert.deepEqual(out.record.moves, actions, `seed ${seed}: the actions are kept`);
    // replay from the recorded setup alone
    const again = buildMatchRecord(out.record.setup, out.record.moves);
    assert.ok(again.ok);
    if (again.ok) assert.deepEqual(again.record, out.record, `seed ${seed}: replaying the record gives the same record`);
    if (end.gameOver) over++;
  }
  assert.ok(over > 200, `most games should end by the rules, saw ${over}`);
  assert.ok(removals > 10, `the removals path should be exercised, saw ${removals}`);
});
