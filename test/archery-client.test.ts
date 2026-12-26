/**
 * The archery web client's logic (src/app/games/archery/_lib): the reducer, the session over a fake socket, the
 * drawing maths and the practice match. No React, no network.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, applyReady, applyShot, suggestedAim, status } from '@beta-gamer/archery';
import { initialClientState, reduce, isMyTurn, myIndex, verdictFor, windWords } from '../src/app/games/archery/_lib/machine';
import { ArcherySession } from '../src/app/games/archery/_lib/session';
import { PracticeSession } from '../src/app/games/archery/_lib/practice';
import { anglesToSpot, spotOfAngles, toSvg, fromSvg, pathAt } from '../src/app/games/archery/_lib/geometry';
import { decodeToken, entryFor } from '../src/app/games/archery/_lib/token';

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = (claims: object) => `${b64({ alg: 'HS256' })}.${b64(claims)}.sig`;

function match(cfg: unknown = {}) {
  const r = createMatch(['a', 'b'], { seed: 11, nowMs: 0, config: cfg });
  if (!r.ok) throw new Error('create');
  return r;
}
class FakeSocket {
  connected = false; handlers: Record<string, Function[]> = {}; sent: Array<[string, any]> = []; disconnected = false;
  on(e: string, f: Function) { (this.handlers[e] ??= []).push(f); }
  emit(e: string, d?: any) { this.sent.push([e, d]); }
  connect() { this.connected = true; }
  disconnect() { this.disconnected = true; this.connected = false; }
  fire(e: string, ...a: any[]) { (this.handlers[e] ?? []).forEach((f) => f(...a)); }
}

describe('archery client', () => {
  test('token: only archery tokens; entry by match type', () => {
    const ok = decodeToken(token({ sessionId: 's', game: 'archery', playerId: 'p', matchType: 'matchmaking', players: [{ id: 'p' }] }));
    assert.ok(ok.ok);
    if (ok.ok) assert.deepEqual(entryFor(ok.claims), { kind: 'queue' });
    assert.deepEqual(decodeToken(token({ sessionId: 's', game: 'ludo', playerId: 'p' })), { ok: false, problem: 'wrong_game' });
    assert.deepEqual(decodeToken('nope'), { ok: false, problem: 'malformed' });
  });

  test('reducer: started, update, stale update ignored, game over', () => {
    const r = match();
    let s = reduce(initialClientState({ playerId: 'a', role: 'player' }), { type: 'connected' });
    s = reduce(s, { type: 'started', payload: { roomId: 'R', players: [{ id: 'a', username: 'Ann' }, { id: 'b', username: 'Bob' }], state: r.state, events: r.events } });
    assert.equal(s.phase, 'playing');
    assert.equal(myIndex(s), 0);
    assert.equal(isMyTurn(s), true);
    const rd = applyReady(r.state, 'a', 2000); if (!rd.ok) throw new Error();
    const aim = suggestedAim(rd.state.scene, 'compound', 'carbon', 1)!;
    const sh = applyShot(rd.state, 'a', { bowId: 'compound', arrowId: 'carbon', ...aim, draw: 1, holdMs: 500 }, { nowMs: 3000, secretSeed: 5 }); if (!sh.ok) throw new Error();
    s = reduce(s, { type: 'update', payload: { events: rd.events, state: rd.state } });
    s = reduce(s, { type: 'update', payload: { events: sh.events, state: sh.state } });
    assert.equal(s.shotSeq, 1);
    assert.equal(s.lastShot?.player, 'a');
    assert.equal(isMyTurn(s), false);
    const stale = reduce(s, { type: 'update', payload: { events: [], state: rd.state } });
    assert.equal(stale, s, 'an older snapshot is ignored');
    s = reduce(s, { type: 'game_over', payload: { winner: 'a', reason: 'forfeit' } });
    assert.equal(s.phase, 'over');
    assert.equal(verdictFor(s), 'win');
    assert.equal(verdictFor(reduce(s, { type: 'game_over', payload: { winner: null, reason: 'draw' } })), 'draw');
    assert.equal(reduce(s, { type: 'update', payload: { events: [], state: { junk: 1 } } }), s, 'junk state ignored');
  });

  test('wind wording matches the server: direction is where the wind blows toward', () => {
    assert.match(windWords(3, 0), /tailwind/);
    assert.match(windWords(3, 90), /from your left/);
    assert.match(windWords(3, 180), /headwind/);
    assert.match(windWords(3, 270), /from your right/);
    assert.equal(windWords(0, 10), 'No wind');
  });

  test('session over a fake socket: connect, reconnect try, queue, start, ready, shoot, update, over', () => {
    const sock = new FakeSocket();
    const claims = { sessionId: 's', game: 'archery', mode: 'live', matchType: 'matchmaking', playerId: 'a', role: 'player' as const, players: [{ id: 'a', displayName: 'Ann' }] };
    const se = new ArcherySession({ claims, createSocket: () => sock });
    se.start();
    sock.fire('connect');
    assert.deepEqual(sock.sent[0], ['game:reconnect', { playerId: 'a' }]);
    sock.fire('game:reconnect:failed');
    assert.equal(sock.sent[1]![0], 'matchmaking:join');
    assert.equal(se.getState().waiting?.kind, 'queue');
    const r = match();
    sock.fire('game:started', { roomId: 'R', players: [{ id: 'a', username: 'Ann' }, { id: 'b', username: 'Bob' }], state: r.state, events: r.events });
    assert.equal(se.getState().phase, 'playing');
    se.ready();
    assert.deepEqual(sock.sent.at(-1), ['archery:ready', { roomId: 'R', playerId: 'a' }]);
    se.shoot({ bowId: 'recurve', arrowId: 'wood', yawDeg: 0, pitchDeg: 3, draw: 1, holdMs: 800 });
    assert.deepEqual(sock.sent.at(-1), ['archery:shoot', { roomId: 'R', playerId: 'a', bowId: 'recurve', arrowId: 'wood', yawDeg: 0, pitchDeg: 3, draw: 1, holdMs: 800 }]);
    const rd = applyReady(r.state, 'a', 2000); if (!rd.ok) throw new Error();
    sock.fire('archery:update', { events: rd.events, state: rd.state, totals: {}, status: status(rd.state) });
    assert.equal(se.getState().match!.phase, 'aiming');
    sock.fire('error', { message: 'Too early: wait for the pause to finish', code: 'too_early' });
    assert.match(se.getState().notice ?? '', /Too early/);
    sock.fire('game:over', { winner: 'b', winners: ['b'], totals: { a: 1, b: 2 }, reason: 'game_over' });
    assert.equal(se.getState().phase, 'over');
    assert.equal(verdictFor(se.getState()), 'lose');
    se.stop();
    assert.equal(sock.disconnected, true);
  });

  test('session: a bad token refuses and halts; spectators need a room', () => {
    const sock = new FakeSocket();
    const claims = { sessionId: 's', game: 'archery', mode: 'live', matchType: 'matchmaking', playerId: 'a', role: 'player' as const, players: [] };
    const se = new ArcherySession({ claims, createSocket: () => sock });
    se.start();
    sock.fire('connect_error', { message: 'x', data: { code: 'TOKEN_EXPIRED' } });
    assert.equal(se.getState().fatal?.code, 'TOKEN_EXPIRED');
    assert.equal(sock.disconnected, true);
    const spec = new ArcherySession({ claims: { ...claims, role: 'spectator' }, createSocket: () => new FakeSocket() });
    assert.equal(spec.getState().fatal?.code, 'MISSING_ROOM');
  });

  test('geometry: pointing at a spot and back, svg round trip, path interpolation', () => {
    const sc = match().state.scene;
    const a = anglesToSpot(sc, 0.3, -0.2);
    const back = spotOfAngles(sc, a.yawDeg, a.pitchDeg);
    assert.ok(Math.abs(back.dx - 0.3) < 1e-9 && Math.abs(back.dy + 0.2) < 1e-9);
    const p = toSvg(0.5, 1); const q = fromSvg(p.x, p.y);
    assert.ok(Math.abs(q.dx - 0.5) < 1e-9 && Math.abs(q.dy - 1) < 1e-9);
    const path = [[0, 0, 1, 0], [1, 2, 3, 10]];
    assert.deepEqual(pathAt(path, 0.5), { x: 1, y: 2, z: 5, i: 1 });
    assert.deepEqual(pathAt(path, 9), { x: 2, y: 3, z: 10, i: 1 });
  });

  test('practice: starts connected, bot readies and shoots by itself, a shot of ours reaches the state', async () => {
    const pr = new PracticeSession({ config: { minPauseMs: 0, readyTimeoutMs: 1000, shotClockMs: 3000 }, seed: 3 });
    const s0 = pr.getState();
    assert.equal(s0.connected, true);
    assert.equal(s0.phase, 'playing');
    pr.ready();
    pr.shoot({ bowId: 'recurve', arrowId: 'wood', yawDeg: 0, pitchDeg: 3, draw: 1, holdMs: 100 });
    assert.equal(pr.getState().match!.history.length, 1);
    assert.equal(pr.getState().lastShot?.player, 'you');
    await new Promise((r) => setTimeout(r, 4200)); // the bot readies (about 0.6 s) and shoots (2.5 s)
    assert.ok(pr.getState().match!.history.length >= 2, 'the bot shot');
    assert.equal(pr.getState().match!.history[1]!.player, 'bot');
    pr.stop();
  });
});
