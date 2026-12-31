// The Ludo handlers now drive @beta-gamer/ludo directly (src/lib/games/ludo/actions.ts + dice.ts); there is no
// engine object any more. These tests prove the swap changed nothing clients or Redis can see: same payloads,
// same strings, same state after every action, and the SAME Math.random consumption (so seeded and biased bot
// dice come out identically). The oracle is the previous in-file engine, kept verbatim at
// packages/ludo/reference/LudoEngine.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { moveAction, migrateLegacyGameData, removeAction, rollAction, startState } from '../src/lib/games/ludo/actions';
import type { LudoGameState } from '../src/lib/games/ludo/actions';
import { LudoEngine as OldEngine } from '../packages/ludo/reference/LudoEngine';
import { LUDO_RULES, LUDO_RULES_CLASSIC, LUDO_RULES_FAST } from '../src/lib/games/ludo/rules';
import type { LudoRules } from '../src/lib/games/ludo/rules';
import type { BotBiasMap } from '../src/lib/games/shared/bot-bias';

const GAMES = Math.max(1, parseInt(process.env.LUDO_ADAPTER_GAMES || '40', 10) || 40);
const json = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const oldEngine = (rules: LudoRules, ids: string[], colors?: any, bias?: BotBiasMap) => new OldEngine(rules as any, ids, colors, bias);

function mulberry32(a: number) {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** A Math.random replacement that counts how often it is called. */
class Rng {
  calls = 0;
  private next: () => number;
  constructor(seed: number) { this.next = mulberry32(seed); }
  draw(): number { this.calls++; return this.next(); }
}
function using<T>(rng: Rng, f: () => T): T {
  const original = Math.random;
  Math.random = () => rng.draw();
  try { return f(); } finally { Math.random = original; }
}
const SIX = (): Rng => { const r = new Rng(0); r.draw = () => { r.calls++; return 0.99; }; return r; }; // bias check false, die = 6
const state = (r: ReturnType<typeof rollAction>): LudoGameState => { assert.equal(r.ok, true, JSON.stringify(r)); return (r as { ok: true; state: LudoGameState }).state; };

// ── today's payloads, copied literally ──────────────────────────────────────
const LITERAL_DEFAULT = {
  tokensPerPlayer: 4, boardSize: 52, homeStraightLen: 5, safeSquares: [0, 8, 13, 21, 26, 34, 39, 47],
  stackActivatesSafeZone: false, stackBlocksPath: false, sixGrantsExtraRoll: true, captureGrantsExtraRoll: true,
  finishGrantsExtraRoll: false, maxConsecutiveSixes: 3, sixesToStart: 1,
  rollAnimationMs: 1200, showNumberMs: 600, pawnMoveMs: 700, pawnCaptureMs: 800, pawnExitBaseMs: 500, turnHandoffMs: 300,
};
test('the rules payloads the server sends are unchanged (timings included)', () => {
  assert.deepEqual(LUDO_RULES, LITERAL_DEFAULT);
  assert.deepEqual(LUDO_RULES_CLASSIC, { ...LITERAL_DEFAULT, stackActivatesSafeZone: true, stackBlocksPath: true, finishGrantsExtraRoll: true });
  assert.deepEqual(LUDO_RULES_FAST, {
    ...LITERAL_DEFAULT, safeSquares: [0, 13, 26, 39], maxConsecutiveSixes: 99,
    rollAnimationMs: 600, showNumberMs: 300, pawnMoveMs: 400, pawnCaptureMs: 400, pawnExitBaseMs: 250, turnHandoffMs: 150,
  });
});

test('the handlers use the package directly: no engine object, no LudoEngine import', () => {
  const src = readFileSync(new URL('../src/lib/games/ludo/socket-handlers.ts', import.meta.url), 'utf8');
  assert.equal(/gd\.engine|LudoEngine/.test(src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')), false);
  const actions = readFileSync(new URL('../src/lib/games/ludo/actions.ts', import.meta.url), 'utf8');
  assert.match(actions, /from '@beta-gamer\/ludo'/);
});

test('a fresh game: startState is exactly what the previous engine reported', () => {
  for (const n of [2, 3, 4]) {
    const ids = Array.from({ length: n }, (_, i) => `p${i}`);
    assert.deepEqual(startState(ids, undefined, LUDO_RULES), oldEngine(LUDO_RULES, ids).getState());
  }
  const w = startState(['a', 'b'], ['green', 'yellow'], LUDO_RULES);
  assert.deepEqual(w.players.map(p => p.color), ['green', 'yellow']);
});

test('the legacy rejection strings, and a rejected roll never touches Math.random', () => {
  const w0 = startState(['p0', 'p1'], undefined, LUDO_RULES);
  const rng = new Rng(1);
  assert.deepEqual(using(rng, () => rollAction(w0, 'p1', LUDO_RULES, {})), { ok: false, error: 'Not your turn' });
  assert.deepEqual(using(rng, () => rollAction(w0, 'ghost', LUDO_RULES, {})), { ok: false, error: 'Not your turn' });
  assert.deepEqual(moveAction(w0, 'p0', 'red_0', LUDO_RULES), { ok: false, error: 'Roll first' });
  assert.equal(rng.calls, 0, 'rejected rolls must not consume randomness');
  const six = SIX();
  const w1 = state(using(six, () => rollAction(w0, 'p0', LUDO_RULES, {})));
  assert.equal(six.calls, 2, 'a valid roll draws exactly the bias check and the die');
  assert.deepEqual(using(six, () => rollAction(w1, 'p0', LUDO_RULES, {})), { ok: false, error: 'Already rolled' });
  assert.equal(six.calls, 2, 'Already rolled must not consume randomness either');
  assert.deepEqual(moveAction(w1, 'p1', 'blue_0', LUDO_RULES), { ok: false, error: 'Not your turn' });
  assert.deepEqual(moveAction(w1, 'p0', 'red_9', LUDO_RULES), { ok: false, error: 'Token cannot move' });
});

test('a scripted short game through the actions', () => {
  let w = startState(['p0', 'p1'], undefined, LUDO_RULES);
  w = state(using(SIX(), () => rollAction(w, 'p0', LUDO_RULES, {})));
  assert.equal(w.dice, 6); assert.deepEqual(w.movableTokens, ['red_0', 'red_1', 'red_2', 'red_3']);
  assert.deepEqual(w.lastEvent, { type: 'rolled', playerId: 'p0', dice: 6 });
  w = state(moveAction(w, 'p0', 'red_0', LUDO_RULES));
  assert.equal(w.players[0].tokens[0].position, 0);
  assert.deepEqual(w.lastEvent, { type: 'moved', playerId: 'p0', tokenId: 'red_0', from: -1, to: 0 });
  assert.equal(w.currentTurn, 0); assert.equal(w.rolled, false); assert.equal(w.dice, null);
  assert.deepEqual(Object.keys(w), ['players', 'currentTurn', 'dice', 'rolled', 'consecutiveSixes', 'movableTokens', 'gameOver', 'winners', 'lastEvent']);
});

test('a corrupt stored state is rejected without a crash and without touching randomness', () => {
  const w = startState(['p0', 'p1'], undefined, LUDO_RULES);
  const bad = json(w); bad.players[0].tokens[0].position = 99;
  const log = console.error; console.error = () => {};
  try {
    const rng = new Rng(3);
    assert.deepEqual(using(rng, () => rollAction(bad, 'p0', LUDO_RULES, {})), { ok: false, error: 'Invalid game state' });
    assert.equal(rng.calls, 0);
    assert.deepEqual(moveAction(bad, 'p0', 'red_0', LUDO_RULES), { ok: false, error: 'Invalid game state' });
    assert.deepEqual(removeAction(bad, 'p0', LUDO_RULES), { ok: false, error: 'Invalid game state' });
  } finally { console.error = log; }
});

// ── the whole thing: actions vs previous engine, identical Math.random ──────
const RULESETS: Array<[string, LudoRules]> = [
  ['default', LUDO_RULES], ['classic', LUDO_RULES_CLASSIC], ['fast', LUDO_RULES_FAST],
  ['sixesToStart2', { ...LUDO_RULES, sixesToStart: 2 }],
  ['allExtraAndBlock', { ...LUDO_RULES, sixGrantsExtraRoll: true, captureGrantsExtraRoll: true, finishGrantsExtraRoll: true, stackBlocksPath: true }],
];
const BIASES: BotBiasMap[] = [{}, { p1: { difficulty: 'hard', elo: 1700 } }, { p0: { difficulty: 'medium' }, p2: { difficulty: 'hard' }, p1: { difficulty: 'easy' } }];

for (const [name, rules] of RULESETS) {
  for (const n of [2, 3, 4]) {
    test(`actions vs previous engine, ${name}, ${n} players, ${GAMES} games (results and Math.random use identical)`, () => {
      for (let g = 0; g < GAMES; g++) {
        const seed = 31_000_000 + RULESETS.findIndex(r => r[0] === name) * 100_000 + n * 10_000 + g;
        const ids = Array.from({ length: n }, (_, i) => `p${i}`);
        const bias = BIASES[g % BIASES.length];
        const colors = g % 4 === 1 ? (['green', 'yellow', 'blue', 'red'] as const).slice(0, n) : undefined;
        let w = startState(ids, colors as any, rules);   // the ONLY state, like gd.gameState
        const o = oldEngine(rules, ids, colors, bias);
        const rngA = new Rng(seed), rngO = new Rng(seed);
        const pick = mulberry32(seed ^ 0x5bd1e995);
        const tag = (step: number, what: string) => `[${name} n=${n} seed=${seed} step=${step}] ${what}`;
        assert.deepEqual(w, o.getState(), tag(0, 'initial'));
        for (let step = 1; step <= 20_000; step++) {
          const st = o.getState();
          if (st.gameOver && pick() < 0.5) break;
          const cur = st.players[st.currentTurn];
          const r = pick();
          let ra: { ok: boolean; state?: LudoGameState; error?: string } = { ok: true }, ro: any, what: string;
          if (r < 0.01 && st.players.length >= 3 && !st.rolled && !st.players.some(p => p.rank !== undefined)) {
            const victim = st.players[Math.floor(pick() * st.players.length)].id; // never a ranked player: Q10, see the end of this file
            what = `remove ${victim}`; ra = removeAction(w, victim, rules); o.removePlayer(victim); ro = o.getState();
          } else if (r < 0.03) {
            what = 'removePlayer(unknown id)'; ra = removeAction(w, 'ghost', rules); o.removePlayer('ghost'); ro = o.getState();
          } else if (r < 0.05) {
            what = 'state stored as JSON and read back (Redis)'; w = json(w); ra = { ok: true, state: w }; ro = o.getState();
          } else if (r < 0.18) {
            const pid = pick() < 0.5 ? cur.id : st.players[Math.floor(pick() * st.players.length)].id;
            if (pick() < 0.5) { what = `roll ${pid} (probe)`; ra = using(rngA, () => rollAction(w, pid, rules, bias)); ro = using(rngO, () => o.rollDice(pid)); }
            else { const tid = pick() < 0.2 ? 'bogus_9' : cur.tokens[Math.floor(pick() * cur.tokens.length)].id; what = `move ${pid} ${tid} (probe)`; ra = moveAction(w, pid, tid, rules); ro = o.moveToken(pid, tid); }
          } else if (!st.rolled) {
            what = `roll ${cur.id}`; ra = using(rngA, () => rollAction(w, cur.id, rules, bias)); ro = using(rngO, () => o.rollDice(cur.id));
          } else {
            const tid = st.movableTokens[Math.floor(pick() * st.movableTokens.length)];
            what = `move ${cur.id} ${tid}`; ra = moveAction(w, cur.id, tid, rules); ro = o.moveToken(cur.id, tid);
          }
          // outcome: an error string, or the new state
          if (typeof ro === 'string') assert.deepEqual(ra, { ok: false, error: ro }, tag(step, what));
          else { assert.equal(ra.ok, true, tag(step, `${what}: rejected (${ra.error})`)); assert.deepEqual(ra.state, ro, tag(step, what)); w = ra.state!; }
          assert.equal(rngA.calls, rngO.calls, tag(step, `${what}: Math.random call count differs`));
          assert.deepEqual(w, o.getState(), tag(step, `${what}: state`));
        }
      }
    });
  }
}

// ── Redis: persisted rooms ──────────────────────────────────────────────────
test('a room persisted by the PREVIOUS version (serialized engine in gameData) migrates and plays on identically', () => {
  const ids = ['p0', 'p1', 'p2'];
  const bias: BotBiasMap = { p1: { difficulty: 'hard', elo: 1500 } };
  const live = oldEngine(LUDO_RULES_CLASSIC, ids, undefined, bias);
  const rng = new Rng(77);
  for (let i = 0; i < 120 && !live.getState().gameOver; i++) {
    const st = live.getState(); const cur = st.players[st.currentTurn].id;
    if (!st.rolled) using(rng, () => live.rollDice(cur)); else live.moveToken(cur, st.movableTokens[0]);
  }
  // what the previous version stored: the engine instance AND the gameState mirror
  const stored: any = json({ engine: live, gameState: live.getState(), botBias: bias, afkTimeoutMs: 15000 });
  assert.equal(typeof stored.engine.getState, 'undefined', 'methods are gone after JSON');
  migrateLegacyGameData(stored);
  assert.equal('engine' in stored, false);
  assert.deepEqual(stored.rules, LUDO_RULES_CLASSIC, 'the rules the room started with survive (not necessarily LUDO_RULES)');
  assert.deepEqual(stored.gameState, live.getState());
  // play on: the migrated room and the still-live old engine agree move for move, with identical randomness
  let w: LudoGameState = stored.gameState;
  const rA = new Rng(99), rO = new Rng(99);
  for (let i = 0; i < 80; i++) {
    const st = live.getState(); if (st.gameOver) break;
    const cur = st.players[st.currentTurn].id;
    if (!st.rolled) { w = state(using(rA, () => rollAction(w, cur, stored.rules, stored.botBias))); using(rO, () => live.rollDice(cur)); }
    else { w = state(moveAction(w, cur, st.movableTokens[0], stored.rules)); live.moveToken(cur, st.movableTokens[0]); }
    assert.deepEqual(w, live.getState());
  }
  assert.equal(rA.calls, rO.calls);
});

test('a room persisted by this version is plain JSON and needs no revive; migrate is a no-op for it', () => {
  const w = startState(['p0', 'p1'], undefined, LUDO_RULES);
  const gd: any = { gameState: w, rules: LUDO_RULES, botBias: { p1: { difficulty: 'hard' } } };
  const stored = json(gd);
  assert.deepEqual(stored, gd);
  migrateLegacyGameData(stored);
  assert.deepEqual(stored, gd);
  const next = state(using(SIX(), () => rollAction(stored.gameState, 'p0', stored.rules, stored.botBias)));
  assert.equal(next.dice, 6);
});

// (Removing again after the LAST player is gone is not tested: a zero-player state is not a valid game, and onAfkForfeit
// ends the game instead of removing when fewer than two others would remain.)
test('removeAction matches the previous engine (unknown id, current, later, last player) and keeps lastEvent', () => {
  let w = startState(['p0', 'p1', 'p2'], undefined, LUDO_RULES);
  const o = oldEngine(LUDO_RULES, ['p0', 'p1', 'p2']);
  w = state(using(SIX(), () => rollAction(w, 'p0', LUDO_RULES, {}))); using(SIX(), () => o.rollDice('p0'));
  for (const id of ['ghost', 'p0', 'p2', 'p1']) {
    w = state(removeAction(w, id, LUDO_RULES)); o.removePlayer(id);
    assert.deepEqual(w, o.getState(), id);
  }
});

// Q10, documented and deliberate: the previous engine kept a hidden finish counter, so after a RANKED player
// was removed the next finisher got a higher rank than the ranks in the state imply. The package derives the
// next rank from the state: highest rank + 1. Only reachable if a finished player is removed, which the AFK
// timer cannot do except in the one-roll window after a finish with an extra roll.

// ── the AFK clock ─────────────────────────────────────────────────────────────
// The Ludo handlers cannot be imported here (they need socket.io), so these read the handler source. They guard the
// SHAPE of two bugs that were real, not the live behaviour; see the README of the Ludo pages to check it live.
const handlersSource = () => readFileSync(new URL('../src/lib/games/ludo/socket-handlers.ts', import.meta.url), 'utf8');
const stripComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

test('every ludo:roll outcome re-arms the AFK clock for whoever acts next (an auto-passed roll once left the old clock running and removed the wrong player)', () => {
  const src = handlersSource();
  const roll = src.slice(src.indexOf("socket.on('ludo:roll'"), src.indexOf("socket.on('ludo:move'"));
  assert.ok(roll.length > 200, 'the scan found the roll handler');
  const at = roll.indexOf('movableTokens.length === 0');
  const autoPass = stripComments(roll.slice(at, roll.indexOf('} else {', at)));
  const movable = stripComments(roll.slice(roll.indexOf('} else {', at)));
  assert.match(autoPass, /clearAfkTimer\(/, 'the roller’s clock must stop when their roll passes the turn');
  assert.match(autoPass, /armClock\(data\.roomId, gd, 'roll'\)/, 'the NEXT player gets a ROLL clock when the turn passes');
  assert.match(autoPass, /gd\.gameState === rolledState/, 'a stale callback must not re-arm a clock that a later action already armed');
  assert.match(movable, /armClock\(data\.roomId, gd, 'move'\)/, 'a roll that leaves a token to move starts the MOVE clock');
});

test('every place that hands the turn on goes through armClock, with the right action (roll after a move or a forfeit, move after a roll)', () => {
  const code = stripComments(handlersSource());
  assert.equal((code.match(/startAfkTimer\(/g) ?? []).length, 1, 'only armClock starts a clock: nothing may bypass its limits and its announcement');
  const calls = [...code.matchAll(/armClock\(\s*[\w.]+,\s*gd,\s*'(roll|move)'\s*\)/g)].map((m) => m[1]);
  assert.deepEqual(calls.sort(), ['move', 'roll', 'roll'], 'auto-passed roll→roll, roll with a movable token→move, move→roll');
  // a seat leaving (inactivity forfeit or resignation) hands the turn on too: a forfeit is always a roll, a resignation by someone else can
  // leave the player on turn with a die rolled and not yet played, which is a MOVE
  assert.match(code, /armClock\(roomId, gd, gd\.gameState\.rolled \? 'move' : 'roll'\)/, 'a seat leaving re-arms the clock for the player now on turn, for the action they are in');
  assert.match(code, /ludo:turn_clock/, 'the clock is announced to the clients');
});

test('the effective limits and the running clock are sent when a game starts, and on reconnect and spectate', () => {
  const code = stripComments(handlersSource());
  assert.equal((code.match(/afk: limitsOf\(gd\), clock: gd\.clock \?\? null, serverNow: Date\.now\(\)/g) ?? []).length, 2, 'reconnect and spectate');
  const started = code.slice(code.indexOf("s?.emit('game:started'"), code.indexOf("ns.to(room.id).emit('ludo:phase'"));
  assert.match(started, /\bafk,/);
  assert.match(started, /\bclock,/);
  assert.match(started, /serverNow: Date\.now\(\)/);
});

test('the first roll uses the ROLL limit (createGameRoom arms it from afkFor(afk, "roll"))', () => {
  const code = stripComments(handlersSource());
  assert.match(code, /config: afkFor\(afk, 'roll'\)/);
  assert.match(code, /afkTimeoutMs: afk\.rollMs, afkWarnMs: afk\.rollWarnMs/);
});
