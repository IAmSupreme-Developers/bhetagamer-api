// Appendix A scenarios, run against the ORIGINAL engine (reference/LudoEngine.ts).
// Run: npx tsx reference/experiments/run-all.ts
import { LudoEngine } from '../LudoEngine';
import { LUDO_RULES, LUDO_RULES_CLASSIC, LudoRules, LudoColor, LUDO_COLORS } from '../rules';
import { forceRoll } from '../../test/helpers/reference';

let failures = 0;
let checks = 0;
function check(id: string, label: string, ok: boolean, detail?: unknown) {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id.padEnd(6)} ${label}${ok ? '' : '  got: ' + JSON.stringify(detail)}`);
}

const ids = ['p0', 'p1', 'p2', 'p3'];

/** positions[i] lists token positions for player i (unlisted tokens stay in base). */
function make(rules: LudoRules, n: number, positions: Record<number, number[]> = {}): LudoEngine {
  const e = new LudoEngine(rules, ids.slice(0, n));
  const s = e.getState();
  for (const [pi, list] of Object.entries(positions)) {
    list.forEach((pos, ti) => {
      const t = s.players[Number(pi)].tokens[ti];
      t.position = pos;
      t.finished = pos === 57;
    });
  }
  e.loadState(s);
  return e;
}
const st = (e: LudoEngine) => e.getState();
const str = (r: unknown): any => {
  if (typeof r === 'string') throw new Error('engine returned error: ' + r);
  return r;
};
const roll = (e: LudoEngine, p: string, d: number) => str(forceRoll(e, p, d));
const move = (e: LudoEngine, p: string, t: string) => str(e.moveToken(p, t));

// ── A1 to A4 ────────────────────────────────────────────────────────────────
{
  const e = make(LUDO_RULES, 2, { 0: [57, 57, 57, 55] });
  let s = roll(e, 'p0', 6);
  check('A1', 'no movable, turn passes, consecutiveSixes 1, dice null, lastEvent rolled',
    s.movableTokens.length === 0 && s.currentTurn === 1 && s.consecutiveSixes === 1 && s.dice === null &&
    JSON.stringify(s.lastEvent) === JSON.stringify({ type: 'rolled', playerId: 'p0', dice: 6 }), s);
  s = roll(e, 'p1', 6);
  check('A2', 'blue 6: consecutiveSixes 2, four movable', s.consecutiveSixes === 2 && s.movableTokens.length === 4, s);
  s = move(e, 'p1', 'blue_0');
  check('A3', 'blue keeps turn, consecutiveSixes stays 2', s.currentTurn === 1 && s.consecutiveSixes === 2, s);
  s = roll(e, 'p1', 6);
  check('A4', 'forfeit after blue two own sixes: cs 0, dice null, currentTurn 0',
    s.consecutiveSixes === 0 && s.dice === null && s.currentTurn === 0, s);
}

// ── B1, B2 ──────────────────────────────────────────────────────────────────
{
  const rules = { ...LUDO_RULES, sixesToStart: 2 };
  const e = make(rules, 2);
  let s = roll(e, 'p0', 6);
  check('B1', 'sixesToStart 2: no movable, currentTurn 1, cs 1',
    s.movableTokens.length === 0 && s.currentTurn === 1 && s.consecutiveSixes === 1, s);
  s = roll(e, 'p1', 6);
  check('B2', 'then blue 6: four movable, cs 2', s.movableTokens.length === 4 && s.consecutiveSixes === 2, s);
}

// ── C1, C2 ──────────────────────────────────────────────────────────────────
{
  const e = make(LUDO_RULES, 3, { 0: [57, 57, 57, 50] });
  roll(e, 'p0', 6);
  const s = move(e, 'p0', 'red_3');
  check('C1', 'finished, red rank 1, currentTurn 0, gameOver false, lastEvent finished',
    s.players[0].rank === 1 && s.currentTurn === 0 && s.gameOver === false && s.lastEvent?.type === 'finished', s);
  const s2 = roll(e, 'p0', 3);
  check('C2', 'red rolls 3: no movable, turn passes to 1, lastEvent rolled {p0,3}',
    s2.movableTokens.length === 0 && s2.currentTurn === 1 &&
    JSON.stringify(s2.lastEvent) === JSON.stringify({ type: 'rolled', playerId: 'p0', dice: 3 }), s2);
}

// ── D4, D6, F ───────────────────────────────────────────────────────────────
{
  const rules4 = { ...LUDO_RULES, homeStraightLen: 4 };
  const e = make(rules4, 2, { 0: [50, -1, -1, -1] });
  roll(e, 'p0', 5);
  const s = move(e, 'p0', 'red_0');
  const tok = s.players[0].tokens[0];
  check('D4a', 'homeStraightLen 4: position 56, not finished', tok.position === 56 && tok.finished === false, tok);
  const saved = JSON.parse(JSON.stringify(s));
  saved.currentTurn = 0; saved.dice = null; saved.rolled = false; saved.consecutiveSixes = 0;
  const outcomes: Record<number, string[]> = {};
  for (let d = 1; d <= 6; d++) {
    const e2 = new LudoEngine(rules4, ['p0', 'p1']);
    e2.loadState(JSON.parse(JSON.stringify(saved)));
    outcomes[d] = roll(e2, 'p0', d).movableTokens;
  }
  const noneForSmall = [1, 2, 3, 4, 5].every(d => outcomes[d].length === 0);
  const sixOnlyBase = outcomes[6].length > 0 && !outcomes[6].includes('red_0');
  check('D4b', 'afterwards no die 1..5 moves it; die 6 moves only base tokens', noneForSmall && sixOnlyBase, outcomes);
}
{
  const rules6 = { ...LUDO_RULES, homeStraightLen: 6 };
  const e = make(rules6, 2, { 0: [50, -1, -1, -1] });
  roll(e, 'p0', 6);
  const s = move(e, 'p0', 'red_0');
  const tok = s.players[0].tokens[0];
  check('D6', 'homeStraightLen 6: position 57, finished', tok.position === 57 && tok.finished === true, tok);
}
{
  const e5 = make(LUDO_RULES, 2, { 0: [50, -1, -1, -1] });
  roll(e5, 'p0', 5);
  const t5 = move(e5, 'p0', 'red_0').players[0].tokens[0];
  const e6 = make(LUDO_RULES, 2, { 0: [50, -1, -1, -1] });
  roll(e6, 'p0', 6);
  const t6 = move(e6, 'p0', 'red_0').players[0].tokens[0];
  check('F', 'roll 5 gives 56 unfinished; roll 6 gives 57 finished',
    t5.position === 56 && !t5.finished && t6.position === 57 && t6.finished, { t5, t6 });
}

// ── E ───────────────────────────────────────────────────────────────────────
{
  const e = make(LUDO_RULES_CLASSIC, 2, { 0: [51, 51, -1, -1], 1: [49, -1, -1, -1] });
  const s0 = st(e);
  s0.currentTurn = 1;
  e.loadState(s0);
  const s = roll(e, 'p1', 6);
  const m = [...s.movableTokens].sort().join(',');
  check('E', 'CLASSIC: movable blue_1,blue_2,blue_3 only (blue_0 blocked across 51-to-0)', m === 'blue_1,blue_2,blue_3', s.movableTokens);
}

// ── CAP1, CAP2, MULTI ───────────────────────────────────────────────────────
{
  const e = make(LUDO_RULES, 2, { 0: [5, -1, -1, -1], 1: [9, 8, -1, -1] });
  roll(e, 'p0', 4);
  const s = move(e, 'p0', 'red_0');
  check('CAP1', 'blue_0 to -1, lastEvent captured {red_0, blue_0}, red keeps turn',
    s.players[1].tokens[0].position === -1 && s.players[1].tokens[1].position === 8 &&
    s.lastEvent?.type === 'captured' && s.lastEvent.tokenId === 'red_0' && s.lastEvent.capturedTokenId === 'blue_0' &&
    s.currentTurn === 0, s);
}
{
  const e = make(LUDO_RULES, 2, { 0: [5, -1, -1, -1], 1: [-1, 8, -1, -1] });
  roll(e, 'p0', 3);
  const s = move(e, 'p0', 'red_0');
  check('CAP2', 'safe square 8: moved {5->8}, blue_1 stays, turn passes',
    s.lastEvent?.type === 'moved' && s.lastEvent.from === 5 && s.lastEvent.to === 8 &&
    s.players[1].tokens[1].position === 8 && s.currentTurn === 1, s);
}
{
  const e = make(LUDO_RULES, 3, { 0: [5, -1, -1, -1], 1: [9, -1, -1, -1], 2: [9, -1, -1, -1] });
  roll(e, 'p0', 4);
  const s = move(e, 'p0', 'red_0');
  check('MULTI', 'both captured, lastEvent names yellow_0',
    s.players[1].tokens[0].position === -1 && s.players[2].tokens[0].position === -1 &&
    s.lastEvent?.type === 'captured' && s.lastEvent.capturedTokenId === 'yellow_0', s);
}

// ── STACK1..3 ───────────────────────────────────────────────────────────────
{
  const e = make(LUDO_RULES_CLASSIC, 2, { 0: [5, 9, -1, -1] });
  roll(e, 'p0', 4);
  const s = move(e, 'p0', 'red_0');
  check('STACK1', 'CLASSIC: lastEvent stacked {position 9, stackSize 2}',
    s.lastEvent?.type === 'stacked' && s.lastEvent.position === 9 && s.lastEvent.stackSize === 2, s.lastEvent);
}
{
  const e = make(LUDO_RULES_CLASSIC, 2, { 0: [5, -1, -1, -1], 1: [9, 9, -1, -1] });
  const s = roll(e, 'p0', 4);
  check('STACK2', 'CLASSIC: blue stack at 9, red_0 not movable', !s.movableTokens.includes('red_0'), s.movableTokens);
}
{
  const variants: [string, Partial<LudoRules>, boolean, boolean][] = [
    ['zone on, block off', { stackActivatesSafeZone: true, stackBlocksPath: false }, true, true],
    ['zone off, block off', { stackActivatesSafeZone: false, stackBlocksPath: false }, true, true],
    ['zone on, block on', { stackActivatesSafeZone: true, stackBlocksPath: true }, false, false],
  ];
  for (const [name, ov, movable, bothCaptured] of variants) {
    const e = make({ ...LUDO_RULES, ...ov }, 2, { 0: [5, -1, -1, -1], 1: [9, 9, -1, -1] });
    const r = roll(e, 'p0', 4);
    const isMovable = r.movableTokens.includes('red_0');
    let captured = false;
    if (isMovable) {
      const s = move(e, 'p0', 'red_0');
      captured = s.players[1].tokens[0].position === -1 && s.players[1].tokens[1].position === -1;
    }
    check('STACK3', `${name}: movable=${movable}${movable ? ', both captured' : ''}`,
      isMovable === movable && (!movable || captured === bothCaptured), { isMovable, captured });
  }
}

// ── EXIT ────────────────────────────────────────────────────────────────────
{
  const e = make(LUDO_RULES, 4);
  roll(e, 'p0', 6);
  let s = move(e, 'p0', 'red_0');
  check('EXIT-a', 'moved {-1 -> 0}, red keeps turn, cs 1',
    s.lastEvent?.type === 'moved' && s.lastEvent.from === -1 && s.lastEvent.to === 0 && s.currentTurn === 0 && s.consecutiveSixes === 1, s);
  s = roll(e, 'p0', 2);
  check('EXIT-b', 'after a 2 only red_0 movable, cs 0',
    s.movableTokens.length === 1 && s.movableTokens[0] === 'red_0' && s.consecutiveSixes === 0, s);
}

// ── WIN ─────────────────────────────────────────────────────────────────────
{
  const e = make(LUDO_RULES, 2, { 0: [57, 57, 57, 56] });
  roll(e, 'p0', 1);
  const s = move(e, 'p0', 'red_3');
  check('WIN', 'gameOver, winners [p0,p1], ranks [1,2]',
    s.gameOver === true && JSON.stringify(s.winners) === '["p0","p1"]' && s.players[0].rank === 1 && s.players[1].rank === 2, s);
}

// ── REMOVE ──────────────────────────────────────────────────────────────────
{
  const e = make(LUDO_RULES, 4);
  const s0 = st(e);
  s0.currentTurn = 2;
  e.loadState(s0);
  e.removePlayer('p2');
  let s = st(e);
  check('REMOVE-a', 'after p2: players p0,p1,p3 and currentTurn 2',
    s.players.map((p: any) => p.id).join() === 'p0,p1,p3' && s.currentTurn === 2, s);
  e.removePlayer('p0');
  s = st(e);
  check('REMOVE-b', 'after p0: players p1,p3 and currentTurn 1',
    s.players.map((p: any) => p.id).join() === 'p1,p3' && s.currentTurn === 1, s);
}

// ── JSON ────────────────────────────────────────────────────────────────────
{
  const e = new LudoEngine(LUDO_RULES, ['p0', 'p1']);
  const s = e.getState();
  const keys = Object.keys(s).sort().join();
  check('JSON', 'fresh getState keys, no lastEvent, round trip identical',
    keys === 'consecutiveSixes,currentTurn,dice,gameOver,movableTokens,players,rolled,winners' &&
    JSON.stringify(JSON.parse(JSON.stringify(s))) === JSON.stringify(s), keys);
}

// ── RNG ─────────────────────────────────────────────────────────────────────
{
  const e = new LudoEngine(LUDO_RULES, ['p0', 'p1']);
  const original = Math.random;
  let calls = 0;
  Math.random = () => { calls++; return 0.5; };
  try { e.rollDice('p0'); } finally { Math.random = original; }
  check('RNG', 'Math.random called exactly twice for a non-bot roll', calls === 2, calls);
}

console.log(`\n${checks - failures}/${checks} checks passed`);
void LUDO_COLORS; void (null as unknown as LudoColor);
process.exit(failures ? 1 : 0);
