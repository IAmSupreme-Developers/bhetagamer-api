/**
 * The archery server glue (src/lib/games/archery/actions.ts) driving @beta-gamer/archery: a whole match through the same
 * functions the socket handlers call, the timers the handler must run, and what a client is allowed to send.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { suggestedAim, swayAt, findBow } from '@beta-gamer/archery';
import {
  startArchery, readyAction, shootAction, timeoutAction, nextTimer, viewOf, scoresOf, gameOverInfo, parseShot, revive, REJECT_TEXT,
} from '../src/lib/games/archery/actions';

const perfect = (state: any, bowId = 'compound', arrowId = 'aluminium') => {
  const aim = suggestedAim(state.scene, bowId, arrowId, 1)!;
  const sw = swayAt(state.scene, state.turn, findBow(bowId)!, 1, 800);
  return { bowId, arrowId, yawDeg: aim.yawDeg - sw.yawDeg, pitchDeg: aim.pitchDeg - sw.pitchDeg, draw: 1, holdMs: 800 };
};

describe('archery server glue', () => {
  test('only two players can start a match', () => {
    assert.equal(startArchery(['a'], undefined, 0, 1), null);
    assert.equal(startArchery(['a', 'b', 'c'], undefined, 0, 1), null);
    assert.equal(startArchery(['a', 'a'], undefined, 0, 1), null);
    assert.ok(startArchery(['a', 'b'], undefined, 0, 1));
  });

  test('tenant gameRules are clamped by the package, junk is ignored', () => {
    const s = startArchery(['a', 'b'], { ends: 99, maxWindSpeed: 'loud', shotClockMs: 5000 }, 0, 1)!;
    assert.equal(s.config.ends, 20);
    assert.equal(s.config.maxWindSpeed, 5);
    assert.equal(s.config.shotClockMs, 5000);
  });

  test('a whole match through the actions, with the timer the handler must run at every step', () => {
    let s = startArchery(['a', 'b'], { ends: 2 }, 1000, 7)!;
    let now = 1000, steps = 0;
    while (s.phase !== 'resolved' && steps++ < 100) {
      const t = nextTimer(s)!;
      assert.ok(t.atMs > now, 'a timer is always in the future');
      assert.equal(t.kind, s.phase === 'awaiting_ready' ? 'ready' : 'shot');
      const pid = s.players[s.turn];
      now += 2500;
      const r = readyAction(s, pid, now); assert.ok(r.ok); if (!r.ok) return; s = r.state;
      now += 1200;
      const sh = shootAction(s, pid, perfect(s), now, 4242 + steps); assert.ok(sh.ok, JSON.stringify(sh)); if (!sh.ok) return; s = sh.state;
    }
    assert.equal(s.phase, 'resolved');
    assert.equal(nextTimer(s), null);
    const over = gameOverInfo(s);
    assert.ok(over.reason === 'game_over' || over.reason === 'draw');
    const v = viewOf(s);
    assert.deepEqual(v.totals, scoresOf(s));
    assert.ok(v.state && v.rules && v.status.over);
  });

  test('a client sends inputs only: a claimed hit point is ignored, junk is refused', () => {
    const s = startArchery(['a', 'b'], undefined, 0, 3)!;
    const r = readyAction(s, 'a', 3000); assert.ok(r.ok); if (!r.ok) return;
    const cheat = { ...perfect(r.state), hitNorm: { x: 0, y: 0 }, points: 10, aimNorm: { x: 0, y: 0 }, power: 1 };
    assert.deepEqual(parseShot(cheat), perfect(r.state));
    assert.equal(shootAction(r.state, 'a', null, 4000, 1).ok, false);
    assert.deepEqual(shootAction(r.state, 'a', 'x', 4000, 1), { ok: false, reason: 'bad_payload' });
    assert.deepEqual(shootAction(r.state, 'a', { bowId: 5 }, 4000, 1), { ok: false, reason: 'bad_payload' });
    assert.deepEqual(shootAction(r.state, 'a', { ...perfect(r.state), draw: 'max' }, 4000, 1), { ok: false, reason: 'bad_input' });
    assert.deepEqual(shootAction(r.state, 'b', perfect(r.state), 4000, 1), { ok: false, reason: 'not_your_turn' });
    for (const reason of ['not_your_turn', 'wrong_phase', 'too_early', 'bad_input', 'bad_equipment', 'draw_too_low', 'game_over', 'bad_payload']) assert.ok(REJECT_TEXT[reason], reason);
  });

  test('the ready timeout and the shot clock drive the match, and autoshots forfeit', () => {
    let s = startArchery(['a', 'b'], { maxAutoShots: 2 }, 0, 9)!;
    let now = 0;
    const timeoutTurn = () => {
      let r = timeoutAction(s, 'ready', now += 10_000); assert.ok(r.ok); if (!r.ok) return; s = r.state;
      r = timeoutAction(s, 'shot', now += 30_000); assert.ok(r.ok); if (!r.ok) return; s = r.state;
    };
    timeoutTurn();                       // end 0: a first, a auto 1
    s = shootAfterReady(s, 'b', now + 3000); now += 6000;     // b: real shot
    s = shootAfterReady(s, 'b', now + 3000); now += 6000;     // end 1: b first, real shot
    timeoutTurn();                       // a auto 2 in a row -> forfeit
    assert.equal(s.phase, 'resolved');
    assert.equal(s.winner, 'b');
    assert.deepEqual(gameOverInfo(s), { winner: 'b', reason: 'forfeit' });
  });

  test('a tied match that hits the safety stop reports a draw (no winner), not an arbitrary win', () => {
    let s = startArchery(['a', 'b'], { ends: 1, maxAutoShots: 10, shootOutMaxEnds: 1 }, 0, 5)!;
    let now = 0;
    for (let i = 0; i < 40 && s.phase !== 'resolved'; i++) {
      let r = timeoutAction(s, 'ready', now += 10_000); if (!r.ok) throw new Error(r.reason); s = r.state;
      r = timeoutAction(s, 'shot', now += 30_000); if (!r.ok) throw new Error(r.reason); s = r.state;
    }
    assert.equal(s.phase, 'resolved');
    assert.deepEqual(gameOverInfo(s), { winner: undefined, reason: 'draw' });
  });

  test('state survives JSON (Redis) and a junk state is refused', () => {
    const s = startArchery(['a', 'b'], undefined, 0, 1)!;
    assert.deepEqual(revive(JSON.parse(JSON.stringify(s))), s);
    assert.equal(revive({ engine: {} }), null);
  });

  test('the handler no longer uses the inbuilt engine, power or aimNorm', () => {
    const dir = path.join(__dirname, '..', 'src', 'lib', 'games', 'archery');
    assert.equal(fs.existsSync(path.join(dir, 'ArcheryEngine.ts')), false);
    const src = fs.readFileSync(path.join(dir, 'socket-handlers.ts'), 'utf8');
    assert.ok(src.includes("from './actions'") && src.includes("socket.on('archery:shoot'") && src.includes("socket.on('archery:ready'"));
    assert.ok(!/ArcheryEngine|aimNorm|minPower/.test(src.replace(/\/\/.*$/gm, '')), 'no old engine code left');
  });
});

function shootAfterReady(s: any, pid: string, now: number) {
  const r = readyAction(s, pid, now); if (!r.ok) throw new Error('ready ' + r.reason);
  const sh = shootAction(r.state, pid, perfect(r.state), now + 900, 77); if (!sh.ok) throw new Error('shot ' + sh.reason);
  return sh.state;
}
