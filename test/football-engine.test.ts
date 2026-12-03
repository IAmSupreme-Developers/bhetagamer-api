/**
 * Pure logic tests for FootballEngine — no sockets, no DB/Redis. Landscape geometry (goals on the
 * left/right edges, not top/bottom — a real design correction, not a rename) and the generic
 * phase-queue system (celebration -> kickoff -> resumed play) are both covered directly, along
 * with the input-reset-on-kickoff fix (a real bug: a player's pre-goal direction used to
 * re-apply at full acceleration the instant the freeze ended, regardless of their current input).
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { FootballEngine, type FootballState } from '../src/lib/games/football/FootballEngine';

const CONFIG = { bounds: { width: 640, height: 360 }, matchDurationMs: 75_000 };
const TICK_MS = 50;
const noopBus = { emit: () => {} };

function makeEngine() {
  const engine = new FootballEngine();
  const state = engine.initialize([['p0'], ['p1']], CONFIG);
  return { engine, state };
}

function tickN(engine: FootballEngine, state: FootballState, n: number): FootballState {
  for (let i = 0; i < n; i++) state = engine.tick(state, TICK_MS, noopBus);
  return state;
}

describe('FootballEngine.initialize', () => {
  test('assigns sides, spawns kickoff positions on the left/right, centers the ball, zero score', () => {
    const { state } = makeEngine();
    assert.equal(state.players.length, 2);
    assert.equal(state.players[0].id, 'p0');
    assert.equal(state.players[0].side, 0);
    assert.equal(state.players[0].x, 80); // near the LEFT edge — side 0 defends x=0
    assert.equal(state.players[1].id, 'p1');
    assert.equal(state.players[1].side, 1);
    assert.equal(state.players[1].x, 560); // near the RIGHT edge (640-80) — side 1 defends x=640
    assert.deepEqual(state.score, [0, 0]);
    assert.equal(state.ball.x, 320);
    assert.equal(state.ball.y, 180);
    assert.equal(state.phase, null);
  });
});

describe('FootballEngine movement', () => {
  test('accelerates toward full joystick input, up to max speed', () => {
    const { engine } = makeEngine();
    let state = engine.initialize([['p0'], ['p1']], CONFIG);
    state = engine.processInput(state, 'p0', { moveX: 1, moveY: 0, kicking: false }, noopBus);
    state = tickN(engine, state, 40); // 2s — plenty of time to reach max speed
    const p0 = state.players.find((p) => p.id === 'p0')!;
    assert.ok(p0.vx > 200 && p0.vx <= 220.0001, `expected vx near MAX_SPEED, got ${p0.vx}`);
  });

  test('decelerates to a stop once input goes idle', () => {
    const { engine } = makeEngine();
    let state = engine.initialize([['p0'], ['p1']], CONFIG);
    state = engine.processInput(state, 'p0', { moveX: 1, moveY: 0, kicking: false }, noopBus);
    state = tickN(engine, state, 10);
    state = engine.processInput(state, 'p0', { moveX: 0, moveY: 0, kicking: false }, noopBus);
    state = tickN(engine, state, 20);
    const p0 = state.players.find((p) => p.id === 'p0')!;
    assert.ok(Math.abs(p0.vx) < 1, `expected velocity to have decayed to ~0, got ${p0.vx}`);
  });
});

describe('FootballEngine ball physics (landscape: goals on left/right, walls on top/bottom)', () => {
  test('bounces off the top/bottom walls', () => {
    const { engine } = makeEngine();
    let state = engine.initialize([['p0'], ['p1']], CONFIG);
    state.ball.x = 320;
    state.ball.y = 5;
    state.ball.vx = 0;
    state.ball.vy = -300;
    state = engine.tick(state, TICK_MS, noopBus);
    assert.ok(state.ball.vy > 0, `expected vy to flip sign after a wall bounce, got ${state.ball.vy}`);
    assert.ok(state.ball.y >= 9, 'ball should be clamped back inside the pitch');
  });

  test('scores when the ball crosses the left goal line inside the mouth — side 1 attacks left, so side 1 scores', () => {
    const { engine } = makeEngine();
    let state = engine.initialize([['p0'], ['p1']], CONFIG);
    state.ball.x = 5;
    state.ball.y = 180; // dead center — well inside the 140-tall mouth
    state.ball.vx = -300;
    state.ball.vy = 0;
    state = engine.tick(state, TICK_MS, noopBus);
    assert.deepEqual(state.score, [0, 1]);
    assert.ok(state.phase && state.phase.id === 'celebration', 'a celebration phase should start immediately on goal');
  });

  test('scores when the ball crosses the right goal line inside the mouth — side 0 attacks right, so side 0 scores', () => {
    const { engine } = makeEngine();
    let state = engine.initialize([['p0'], ['p1']], CONFIG);
    state.ball.x = 635;
    state.ball.y = 180;
    state.ball.vx = 300;
    state.ball.vy = 0;
    state = engine.tick(state, TICK_MS, noopBus);
    assert.deepEqual(state.score, [1, 0]);
  });

  test('does NOT score when the ball crosses a goal line outside the mouth — bounces like a wall instead', () => {
    const { engine } = makeEngine();
    let state = engine.initialize([['p0'], ['p1']], CONFIG);
    state.ball.x = 5;
    state.ball.y = 20; // well outside the 140-tall mouth centered at 180
    state.ball.vx = -300;
    state.ball.vy = 0;
    state = engine.tick(state, TICK_MS, noopBus);
    assert.deepEqual(state.score, [0, 0]);
    assert.equal(state.phase, null);
    assert.ok(state.ball.vx > 0, 'should have bounced back rightward');
  });

  test('an own goal scores for the opponent, not the player who caused it', () => {
    const { engine } = makeEngine();
    let state = engine.initialize([['p0'], ['p1']], CONFIG);
    // side 0 defends x=0 (left) — push the ball across THAT line via pure physics, no player nearby.
    state.ball.x = 5;
    state.ball.y = 180;
    state.ball.vx = -300;
    state.ball.vy = 0;
    state = engine.tick(state, TICK_MS, noopBus);
    assert.deepEqual(state.score, [0, 1], "crossing side 0's own line scores for side 1, regardless of who touched it last");
  });
});

describe('FootballEngine goal phase sequence', () => {
  test('celebration freezes the ball exactly where the goal happened, then kickoff resets positions, then play resumes', () => {
    const { engine } = makeEngine();
    let state = engine.initialize([['p0'], ['p1']], CONFIG);
    state.ball.x = 5; state.ball.y = 180; state.ball.vx = -300; state.ball.vy = 0;
    state = engine.tick(state, TICK_MS, noopBus); // goal fires — celebration starts

    assert.equal(state.phase?.id, 'celebration');
    const ballAtGoal = { x: state.ball.x, y: state.ball.y };

    // Mid-celebration: nothing moves, even with input held.
    state = engine.processInput(state, 'p0', { moveX: 1, moveY: 0, kicking: false }, noopBus);
    state = tickN(engine, state, 10); // 500ms of a 1500ms celebration
    assert.equal(state.ball.x, ballAtGoal.x, 'ball should stay exactly where the goal happened during celebration');
    assert.equal(state.phase?.id, 'celebration');

    // Run out the rest of celebration (1000ms more) — should transition into kickoff and reset positions immediately.
    state = tickN(engine, state, 20);
    assert.equal(state.phase?.id, 'kickoff');
    assert.equal(state.ball.x, 320, 'kickoff phase should have already reset the ball to center');
    assert.equal(state.ball.y, 180);
    const p0 = state.players.find((p) => p.id === 'p0')!;
    assert.equal(p0.x, 80, 'players should be back at their kickoff spawn once the kickoff phase starts');
    assert.equal(p0.inputX, 0, 'stale pre-goal input must be cleared — this is the real bug being fixed');

    // Still frozen during kickoff, even with fresh input held.
    state = engine.processInput(state, 'p0', { moveX: 1, moveY: 0, kicking: false }, noopBus);
    state = tickN(engine, state, 5); // 250ms of an 800ms kickoff freeze
    assert.equal(p0.x, state.players.find((p) => p.id === 'p0')!.x, 'movement should still be frozen mid-kickoff');
    assert.equal(state.phase?.id, 'kickoff');

    // Run out kickoff — play should resume, and the held input should now actually apply.
    state = tickN(engine, state, 20);
    assert.equal(state.phase, null, 'phase should clear once kickoff ends');
    const p0After = state.players.find((p) => p.id === 'p0')!;
    assert.ok(p0After.vx > 0, 'the input held through the freeze should now move the player, from a clean neutral start');
  });

  test("a player's stale pre-goal direction does not silently resume the instant the freeze ends", () => {
    const { engine } = makeEngine();
    let state = engine.initialize([['p0'], ['p1']], CONFIG);
    // p0 was holding hard right before the goal.
    state = engine.processInput(state, 'p0', { moveX: 1, moveY: 0, kicking: false }, noopBus);
    state = tickN(engine, state, 5);
    const preGoalVx = state.players.find((p) => p.id === 'p0')!.vx;
    assert.ok(preGoalVx > 0, 'sanity check: p0 should actually be moving right before the goal');

    // Goal happens (side 1 scores) while p0 is still holding right.
    state.ball.x = 5; state.ball.y = 180; state.ball.vx = -300; state.ball.vy = 0;
    state = engine.tick(state, TICK_MS, noopBus);

    // p0 releases the stick entirely (or never sends another input) through the whole freeze.
    state = tickN(engine, state, 60); // celebration (1500ms) + kickoff (800ms) = 2300ms, well covered by 3000ms
    const p0 = state.players.find((p) => p.id === 'p0')!;
    assert.equal(state.phase, null, 'freeze should be fully over by now');
    assert.equal(p0.vx, 0, 'with no input held during or after the freeze, the player must not be moving — the old stale-input bug would have kept it moving right');
  });
});

describe('FootballEngine dribble vs kick', () => {
  test('dribbling eases the ball toward the possessing player without a speed spike', () => {
    const { engine } = makeEngine();
    let state = engine.initialize([['p0'], ['p1']], CONFIG);
    const p0 = state.players.find((p) => p.id === 'p0')!;
    p0.x = 300; p0.y = 180; p0.vx = 50; p0.vy = 0; p0.facingX = 1; p0.facingY = 0;
    state.ball.x = 315; state.ball.y = 180; state.ball.vx = 0; state.ball.vy = 0;
    state = engine.tick(state, TICK_MS, noopBus);
    const ballSpeed = Math.hypot(state.ball.vx, state.ball.vy);
    assert.ok(ballSpeed < 100, `dribble-follow should ease gently, not spike — got speed ${ballSpeed}`);
  });

  test('a charged-and-released kick sends the ball well above dribble speeds', () => {
    const { engine } = makeEngine();
    let state = engine.initialize([['p0'], ['p1']], CONFIG);
    const p0 = state.players.find((p) => p.id === 'p0')!;
    p0.x = 300; p0.y = 180;
    state.ball.x = 305; state.ball.y = 180; state.ball.vx = 0; state.ball.vy = 0;

    state = engine.processInput(state, 'p0', { moveX: 1, moveY: 0, kicking: true }, noopBus);
    state = tickN(engine, state, 10); // charge for 500ms
    state = engine.processInput(state, 'p0', { moveX: 1, moveY: 0, kicking: false }, noopBus); // release

    const ballSpeed = Math.hypot(state.ball.vx, state.ball.vy);
    assert.ok(ballSpeed >= 260, `expected at least KICK_MIN_SPEED, got ${ballSpeed}`);
    assert.ok(state.ball.vx > 0, 'should kick in the aimed direction');
  });
});

describe('FootballEngine.validateInput', () => {
  test('rejects an input vector with magnitude greater than 1', () => {
    const { engine, state } = makeEngine();
    assert.equal(engine.validateInput!(state, 'p0', { moveX: 2, moveY: 0, kicking: false }), false);
    assert.equal(engine.validateInput!(state, 'p0', { moveX: 0.7, moveY: 0.7, kicking: false }), true);
  });
});

describe('FootballEngine.checkGameOver', () => {
  test('returns null before the match duration elapses', () => {
    const { engine, state } = makeEngine();
    assert.equal(engine.checkGameOver(state), null);
  });

  test('declares the higher-scoring side the winner once time is up', () => {
    const { engine } = makeEngine();
    let state = engine.initialize([['p0'], ['p1']], CONFIG);
    state.score = [2, 1];
    state.elapsedMs = CONFIG.matchDurationMs;
    const result = engine.checkGameOver(state);
    assert.deepEqual(result, { winner: 'p0', reason: 'full_time' });
  });

  test('declares a draw on a tied score at full time', () => {
    const { engine } = makeEngine();
    let state = engine.initialize([['p0'], ['p1']], CONFIG);
    state.score = [3, 3];
    state.elapsedMs = CONFIG.matchDurationMs;
    const result = engine.checkGameOver(state);
    assert.deepEqual(result, { winner: null, reason: 'draw' });
  });
});

describe('FootballEngine.serialize', () => {
  test('exposes phase as null during normal play, and as {id, remainingMs, frozen} during one', () => {
    const { engine } = makeEngine();
    let state = engine.initialize([['p0'], ['p1']], CONFIG);
    assert.equal(engine.serialize(state).phase, null);

    state.ball.x = 5; state.ball.y = 180; state.ball.vx = -300; state.ball.vy = 0;
    state = engine.tick(state, TICK_MS, noopBus);
    const serialized = engine.serialize(state) as { phase: { id: string; remainingMs: number; frozen: boolean } | null };
    assert.equal(serialized.phase?.id, 'celebration');
    assert.equal(serialized.phase?.frozen, true);
    assert.ok(serialized.phase!.remainingMs > 0 && serialized.phase!.remainingMs <= 1500);
  });
});
