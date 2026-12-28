/**
 * src/lib/games/pool/play.ts and record.ts: the glue between the room's data (the wire shape the apps read) and @beta-gamer/pool.
 * No sockets: plain functions on plain JSON.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initialState, simulateShot, RULES_VERSION, AUTO_SHOT_POWER, verifyMatchRecord } from '@beta-gamer/pool';
import { stateOf, initialGameData, playShot, autoShotFor, mayAutoShoot } from '../src/lib/games/pool/play';
import { matchRecordOf, endingAction } from '../src/lib/games/pool/record';
import type { PoolGameData } from '../src/lib/games/pool/types';

const CFG = { afkWarnMs: 60_000, afkTimeoutMs: 90_000, maxAutoShots: 2 };
const newGd = (config = CFG): PoolGameData => ({ ...initialGameData(['p0', 'p1'], config), sessionId: 's1' } as unknown as PoolGameData);
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

test('the room data holds the rack in the canonical order with ids, and converts to the package state and back unchanged', () => {
  const gd = newGd();
  assert.deepEqual(gd.ballPositions.map(b => b.id), initialState().balls.map(b => b.id));
  assert.deepEqual(stateOf(gd), initialState());
  assert.deepEqual(gd.setup, { players: ['p0', 'p1'], config: CFG });
  assert.deepEqual(gd.actions, []);
});

test('the array order of ballPositions does not matter: balls are found by index (the old client/server order bug)', () => {
  const gd = newGd();
  const shuffled = clone(gd);
  shuffled.ballPositions = [...gd.ballPositions].reverse();
  assert.deepEqual(stateOf(shuffled), stateOf(gd));
  const a = playShot(gd, 'p0', { power: 60, rotation: 0.02 });
  const b = playShot(shuffled, 'p0', { power: 60, rotation: 0.02 });
  assert.ok(a.ok && b.ok);
  assert.deepEqual(a.gameData.ballPositions, b.gameData.ballPositions);
});

test('a shot gives the full new room data, the wire outcome and the trajectory; the old data is not touched', () => {
  const gd = newGd();
  const before = clone(gd);
  const r = playShot(gd, 'p0', { power: 60, rotation: 0.02 });
  assert.deepEqual(gd, before);
  assert.ok(r.ok);
  const direct = simulateShot(initialState(), { power: 60, rotation: 0.02 });
  assert.ok(direct.ok);
  assert.deepEqual(r.gameData.ballPositions.map(b => [b.x, b.y, b.inHole]), direct.state.balls.map(b => [b.x, b.y, b.inHole]));
  assert.equal(r.gameData.turn, direct.state.turn);
  assert.equal(r.gameData.foul, direct.state.foul);
  assert.equal(r.gameData.ballInHand, direct.state.ballInHand);
  assert.deepEqual(r.gameData.scores, [direct.state.players[0].score, direct.state.players[1].score]);
  assert.deepEqual(r.outcome.playerGroups, r.gameData.playerGroups);
  assert.equal(r.outcome.turn, r.gameData.turn);
  assert.equal(r.outcome.ballInHand, r.gameData.ballInHand);
  assert.deepEqual(Object.keys(r.outcome).sort(), ['ballInHand', 'ballPositions', 'foul', 'gameWon', 'playerGroups', 'scores', 'switchTurn', 'turn', 'winner']);
  assert.equal(r.gameData.sessionId, 's1', 'other room fields are kept');
  assert.deepEqual(r.gameData.actions, [{ type: 'shot', player: 0, power: 60, rotation: 0.02 }]);
  assert.ok(r.trajectory.length > 5);
  assert.deepEqual(r.shot, { power: 60, rotation: 0.02 });
  assert.equal(r.gameData.awaitingOutcome, false);
});

test('rejections: bad numbers, ball-in-hand spots, a finished game', () => {
  const gd = newGd();
  for (const [p, r] of [[0, 1], [-1, 1], [NaN, 1], [Infinity, 1], [null, 1], ['5', 1], [10, NaN], [10, null], [10, '1'], [undefined, undefined]] as const)
    assert.deepEqual(playShot(gd, 'p0', { power: p, rotation: r }), { ok: false, error: 'Invalid shot' }, `${p} ${r}`);
  assert.deepEqual(playShot({ ...gd, gameOver: true }, 'p0', { power: 10, rotation: 1 }), { ok: false, error: 'Game is not in progress' });
  // a spot is only looked at with ball in hand
  const sp = playShot(gd, 'p0', { power: 10, rotation: 1, cueBallPos: { x: 1090, y: 413 } });
  assert.ok(sp.ok, 'ignored without ball in hand, even on top of the black');
  assert.equal('cueBallPos' in (sp.ok ? sp.shot : {}), false);
  const hand = { ...gd, ballInHand: true };
  assert.deepEqual(playShot(hand, 'p0', { power: 10, rotation: 1, cueBallPos: { x: 1090, y: 413 } }), { ok: false, error: 'Invalid cue ball placement' });
  assert.deepEqual(playShot(hand, 'p0', { power: 10, rotation: 1, cueBallPos: { x: 62, y: 62 } }), { ok: false, error: 'Invalid cue ball placement' });
  assert.deepEqual(playShot(hand, 'p0', { power: 10, rotation: 1, cueBallPos: { x: 'a', y: 1 } as never }), { ok: false, error: 'Invalid cue ball placement' });
  const good = playShot(hand, 'p0', { power: 10, rotation: 0, cueBallPos: { x: 300, y: 413 } });
  assert.ok(good.ok);
  assert.deepEqual(good.shot.cueBallPos, { x: 300, y: 413 });
  assert.deepEqual(good.gameData.actions![0], { type: 'shot', player: 0, power: 10, rotation: 0, cue: { x: 300, y: 413 } });
});

test('power is cut to the maximum and logged as played', () => {
  const r = playShot(newGd(), 'p0', { power: 1e9, rotation: 0.01 });
  assert.ok(r.ok);
  assert.equal(r.shot.power, 75);
  assert.equal((r.gameData.actions![0] as { power: number }).power, 75);
});

test('the automatic-shot count: an automatic shot adds one, a real shot of that player sets it back to 0', () => {
  let gd = newGd();
  assert.equal(mayAutoShoot(gd, 'p0'), true);
  assert.equal(mayAutoShoot(newGd({ ...CFG, maxAutoShots: 0 }), 'p0'), false, 'default config: never');
  const a = playShot(gd, 'p0', autoShotFor(gd), { auto: true });
  assert.ok(a.ok);
  assert.deepEqual(a.gameData.autoShots, { p0: 1 });
  assert.deepEqual(a.gameData.actions![0], { type: 'shot', player: 0, power: AUTO_SHOT_POWER, rotation: (a.gameData.actions![0] as { rotation: number }).rotation, auto: true });
  gd = { ...a.gameData, turn: 0 };
  assert.equal(mayAutoShoot(gd, 'p0'), true);
  const b = playShot(gd, 'p0', autoShotFor(gd), { auto: true });
  assert.ok(b.ok);
  assert.deepEqual(b.gameData.autoShots, { p0: 2 });
  assert.equal(mayAutoShoot({ ...b.gameData }, 'p0'), false, 'two in a row is the limit');
  const c = playShot({ ...b.gameData, turn: 0 }, 'p0', { power: 20, rotation: 0.4 });
  assert.ok(c.ok);
  assert.deepEqual(c.gameData.autoShots, { p0: 0 });
  assert.equal(mayAutoShoot({ ...c.gameData }, 'p0'), true);
  assert.equal(mayAutoShoot(gd, 'other'), true, 'counts are per player');
});

test('the automatic shot follows ball in hand: it brings a legal spot', () => {
  const gd = { ...newGd(), ballInHand: true };
  const s = autoShotFor(gd);
  assert.ok(s.cueBallPos);
  assert.ok(playShot(gd, 'p0', s, { auto: true }).ok);
});

test('endingAction names the loser by seat', () => {
  assert.deepEqual(endingAction({ playerIds: ['p0', 'p1'] }, 'p1', 'resign'), { type: 'resign', player: 1 });
  assert.deepEqual(endingAction({ playerIds: ['p0', 'p1'] }, 'p0', 'leave'), { type: 'leave', player: 0 });
  assert.deepEqual(endingAction({ playerIds: ['p0', 'p1'] }, 'p0', 'afk'), { type: 'afk' });
});

test('matchRecordOf replays the stored actions; with an ending logged it carries the result; it falls back when the log is not a legal game', () => {
  let gd = newGd();
  for (let i = 0; i < 6; i++) {
    const r = playShot(gd, gd.playerIds[gd.turn], autoShotFor(gd), { auto: i % 2 === 0 });
    assert.ok(r.ok);
    gd = r.gameData;
  }
  const open = matchRecordOf(gd) as any;
  assert.equal(open.moves.length, 6);
  assert.equal(open.rulesVersion, RULES_VERSION);
  assert.equal(open.snapshot.result, null);
  assert.equal(open.snapshot.shots.length, 6);
  assert.deepEqual(open.setup, { players: ['p0', 'p1'], config: CFG });
  const closed = matchRecordOf({ ...gd, actions: [...gd.actions!, endingAction(gd, 'p1', 'resign')] }) as any;
  assert.deepEqual(closed.snapshot.result, { winner: 0, reason: 'resignation' });
  assert.deepEqual(verifyMatchRecord({ setup: { config: closed.setup.config }, moves: closed.moves, snapshot: closed.snapshot, rulesVersion: closed.rulesVersion }), { ok: true });

  const origError = console.error; console.error = () => {};
  try {
    const bad = matchRecordOf({ ...gd, actions: [{ type: 'shot', player: 1, power: 10, rotation: 0 } as never] }) as any;
    assert.equal(bad.snapshot.result, null);
    assert.ok(Array.isArray(bad.snapshot.ballPositions), 'the room\'s own state');
    assert.equal(bad.rulesVersion, RULES_VERSION);
  } finally { console.error = origError; }
  assert.deepEqual((matchRecordOf({}) as any).moves, []);
});

test('the pool server code no longer imports the web test client\'s physics or the old headless engine', () => {
  const files = ['socket-handlers.ts', 'play.ts', 'record.ts', 'config.ts', 'types.ts', 'gameDataUtils.ts'];
  for (const f of files) {
    const text = readFileSync(new URL(`../src/lib/games/pool/${f}`, import.meta.url), 'utf8');
    assert.ok(!/app\/games\/pool\/lib/.test(text), `${f} imports the web client's lib`);
    assert.ok(!/HeadlessPool|HeadlessGameWorld/.test(text), `${f} uses the old engine`);
  }
});
