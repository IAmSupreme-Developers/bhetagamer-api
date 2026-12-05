// Hand-written vector specs (plan Stage 5). A spec is a SETUP plus STEPS. The recorder runs every
// step through the ORIGINAL engine (the oracle) and stores what it did; the package must agree.
// Every step carries a `guard`: it checks the oracle really behaved the way the vector's name
// claims, so a wrong setup fails loudly here instead of becoming a meaningless vector.
export type Color = 'red' | 'blue' | 'yellow' | 'green';
export type Act =
  | { kind: 'roll'; playerId: string; dice: number }
  | { kind: 'move'; playerId: string; tokenId: string }
  | { kind: 'remove'; playerId: string };
export type RulesSel = 'default' | 'classic' | 'fast' | Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Wire = any;

export interface Setup {
  /** positions[i] lists token positions of player i; unlisted tokens stay in base (-1). */
  positions?: Record<number, number[]>;
  currentTurn?: number;
  consecutiveSixes?: number;
  ranks?: Record<number, number>;
  winners?: string[];
  tokensPerPlayer?: number;
}
export interface Step {
  act: Act;
  /** Called with the state before and after (a string = the oracle's rejection text). Throw if the oracle did not do what the name says. */
  guard: (before: Wire, after: Wire | string) => void;
}
export interface Spec {
  name: string;
  tags: string[];
  rules: RulesSel;
  /** Rules the ORACLE runs with, when the vector's `rules` are intentionally ignored by the package (Q4, Q5). */
  oracleRules?: RulesSel;
  colors: Color[];
  setup: Setup;
  steps: Step[];
  note?: string;
}

const fail = (m: string): never => { throw new Error(m); };
export const roll = (playerId: string, dice: number): Act => ({ kind: 'roll', playerId, dice });
export const move = (playerId: string, tokenId: string): Act => ({ kind: 'move', playerId, tokenId });
export const remove = (playerId: string): Act => ({ kind: 'remove', playerId });

/** The wire state a fresh setup has (no die pending, so movableTokens is empty: nothing for the package to be trusted with). */
export function buildWire(colors: Color[], s: Setup): Wire {
  const n = s.tokensPerPlayer ?? 4;
  return {
    players: colors.map((color, i) => {
      const p: Wire = {
        id: `p${i}`, color,
        tokens: Array.from({ length: n }, (_, j) => {
          const pos = s.positions?.[i]?.[j] ?? -1;
          return { id: `${color}_${j}`, color, index: j, position: pos, finished: pos === 57 };
        }),
      };
      if (s.ranks?.[i] !== undefined) p.rank = s.ranks[i];
      return p;
    }),
    currentTurn: s.currentTurn ?? 0, dice: null, rolled: false, consecutiveSixes: s.consecutiveSixes ?? 0,
    movableTokens: [], gameOver: false, winners: s.winners ? s.winners.slice() : [],
  };
}

// ── guard helpers ───────────────────────────────────────────────────────────
const ok = (a: Wire | string, why: string): Wire => (typeof a === 'string' ? fail(`${why}: oracle rejected: ${a}`) : a);
const tok = (w: Wire, id: string) => w.players.flatMap((p: Wire) => p.tokens).find((t: Wire) => t.id === id);
export const g = {
  none: (): Step['guard'] => () => {},
  rejected: (text: string): Step['guard'] => (_b, a) => { if (a !== text) fail(`expected rejection "${text}", got ${JSON.stringify(a)}`); },
  /** accepted, and every listed predicate holds on the after-state */
  after: (...checks: Array<[string, (w: Wire, before: Wire) => boolean]>): Step['guard'] => (b, a) => {
    const w = ok(a, 'step');
    for (const [why, f] of checks) if (!f(w, b)) fail(`guard failed: ${why}\n${JSON.stringify(w)}`);
  },
};
export const c = {
  turn: (n: number): [string, (w: Wire) => boolean] => [`currentTurn is ${n}`, w => w.currentTurn === n],
  sixes: (n: number): [string, (w: Wire) => boolean] => [`consecutiveSixes is ${n}`, w => w.consecutiveSixes === n],
  diceNull: (): [string, (w: Wire) => boolean] => ['dice is null', w => w.dice === null && w.rolled === false],
  movable: (...ids: string[]): [string, (w: Wire) => boolean] => [`movableTokens is ${ids.join(',') || '(none)'}`, w => JSON.stringify(w.movableTokens) === JSON.stringify(ids)],
  movableCount: (n: number): [string, (w: Wire) => boolean] => [`${n} movable tokens`, w => w.movableTokens.length === n],
  movableLacks: (id: string): [string, (w: Wire) => boolean] => [`${id} is not movable`, w => w.movableTokens.indexOf(id) === -1 && w.movableTokens.length > 0],
  at: (id: string, pos: number): [string, (w: Wire) => boolean] => [`${id} at ${pos}`, w => tok(w, id).position === pos],
  last: (type: string, extra: Record<string, unknown> = {}): [string, (w: Wire) => boolean] => [
    `lastEvent is ${type}`, w => !!w.lastEvent && w.lastEvent.type === type && Object.keys(extra).every(k => JSON.stringify(w.lastEvent[k]) === JSON.stringify(extra[k])),
  ],
  unfinished: (id: string): [string, (w: Wire) => boolean] => [`${id} not finished`, w => tok(w, id).finished === false],
  rank: (i: number, r: number): [string, (w: Wire) => boolean] => [`player ${i} rank ${r}`, w => w.players[i].rank === r],
  over: (b: boolean): [string, (w: Wire) => boolean] => [`gameOver is ${b}`, w => w.gameOver === b],
  winners: (...ids: string[]): [string, (w: Wire) => boolean] => [`winners ${ids.join(',')}`, w => JSON.stringify(w.winners) === JSON.stringify(ids)],
  ids: (...ids: string[]): [string, (w: Wire) => boolean] => [`players ${ids.join(',')}`, w => JSON.stringify(w.players.map((p: Wire) => p.id)) === JSON.stringify(ids)],
};

const R2: Color[] = ['red', 'blue'];
const R3: Color[] = ['red', 'blue', 'yellow'];
const R4: Color[] = ['red', 'blue', 'yellow', 'green'];
const CAPTURED = 'captured';
const S = (act: Act, guard: Step['guard']): Step => ({ act, guard });

export function handSpecs(): Spec[] {
  const out: Spec[] = [];
  const add = (s: Spec) => out.push(s);

  // ── leaving base ──────────────────────────────────────────────────────────
  add({ name: 'base exit with a six', tags: ['base'], rules: 'default', colors: R2, setup: {}, steps: [
    S(roll('p0', 6), g.after(c.movableCount(4), c.sixes(1))),
    S(move('p0', 'red_0'), g.after(c.at('red_0', 0), c.last('moved', { from: -1, to: 0 }), c.turn(0), c.sixes(1))),
  ] });
  add({ name: 'no exit without a six (all in base, roll 3 passes the turn)', tags: ['base'], rules: 'default', colors: R2, setup: {}, steps: [
    S(roll('p0', 3), g.after(c.turn(1), c.diceNull(), c.movable(), c.last('rolled', { playerId: 'p0', dice: 3 }))),
  ] });
  add({ name: 'EXIT: four players, six then a 2 leaves only the exited token movable', tags: ['base', 'rule:sixGrantsExtraRoll'], rules: 'default', colors: R4, setup: {}, steps: [
    S(roll('p0', 6), g.after(c.movableCount(4))),
    S(move('p0', 'red_0'), g.after(c.turn(0), c.sixes(1))),
    S(roll('p0', 2), g.after(c.movable('red_0'), c.sixes(0))),
    S(move('p0', 'red_0'), g.after(c.at('red_0', 2), c.turn(1))),
  ] });

  // ── Q1: carried six counter (A1 to A4) ────────────────────────────────────
  add({ name: 'Q1 six with no movable token passes the turn and carries the count to the next player', tags: ['Q1', 'rule:maxConsecutiveSixes'], rules: 'default', colors: R2,
    setup: { positions: { 0: [57, 57, 57, 55] } }, steps: [
      S(roll('p0', 6), g.after(c.turn(1), c.sixes(1), c.diceNull(), c.last('rolled', { playerId: 'p0', dice: 6 }))),
      S(roll('p1', 6), g.after(c.sixes(2), c.movableCount(4), c.turn(1))),
      S(move('p1', 'blue_0'), g.after(c.turn(1), c.sixes(2))),
      S(roll('p1', 6), g.after(c.sixes(0), c.diceNull(), c.turn(0))),
    ] });

  // ── Q2: sixesToStart 2 (B1, B2) ───────────────────────────────────────────
  add({ name: 'Q2 sixesToStart 2: the first six finds nothing movable, the next player then has the second', tags: ['Q2', 'rule:sixesToStart'], rules: { sixesToStart: 2 }, colors: R2, setup: {}, steps: [
    S(roll('p0', 6), g.after(c.turn(1), c.sixes(1), c.movable())),
    S(roll('p1', 6), g.after(c.movableCount(4), c.sixes(2))),
  ] });
  add({ name: 'sixesToStart 1 (default) lets a single six leave base', tags: ['rule:sixesToStart'], rules: { sixesToStart: 1 }, colors: R2, setup: {}, steps: [
    S(roll('p0', 6), g.after(c.movableCount(4))),
  ] });

  // ── ring, wrap, stretch, finish ───────────────────────────────────────────
  add({ name: 'ring move: red 5 plus 2', tags: ['ring'], rules: 'default', colors: R2, setup: { positions: { 0: [5] } }, steps: [
    S(roll('p0', 2), g.after(c.movable('red_0'))),
    S(move('p0', 'red_0'), g.after(c.at('red_0', 7), c.last('moved', { from: 5, to: 7 }), c.turn(1))),
  ] });
  for (const color of ['blue', 'yellow', 'green'] as Color[]) {
    const colors: Color[] = ['red', color]; // two players: red is p0, the wrapping colour is p1
    add({ name: `wrap: ${color} at 50 rolls 4 and lands on ring 2 across the 51 to 0 boundary`, tags: ['wrap', `colour:${color}`], rules: 'default', colors, setup: { currentTurn: 1, positions: { 1: [50] } }, steps: [
      S(roll('p1', 4), g.after(c.movable(`${color}_0`))),
      S(move('p1', `${color}_0`), g.after(c.at(`${color}_0`, 2), c.turn(0))),
    ] });
  }
  add({ name: 'home entry: red at 49 rolls 2 into the stretch (52), skipping ring cell 51', tags: ['stretch'], rules: 'default', colors: R2, setup: { positions: { 0: [49] } }, steps: [
    S(roll('p0', 2), g.none()), S(move('p0', 'red_0'), g.after(c.at('red_0', 52))),
  ] });
  add({ name: 'home entry: blue at its last ring cell 11 rolls 1 into the stretch (52)', tags: ['stretch', 'colour:blue'], rules: 'default', colors: R2, setup: { currentTurn: 1, positions: { 1: [11] } }, steps: [
    S(roll('p1', 1), g.none()), S(move('p1', 'blue_0'), g.after(c.at('blue_0', 52))),
  ] });
  add({ name: 'stretch moves: 52 plus 2 is 54, then 55 plus 2 finishes at 57', tags: ['stretch'], rules: 'default', colors: R2, setup: { positions: { 0: [52, 55] } }, steps: [
    S(roll('p0', 2), g.after(c.movable('red_0', 'red_1'))),
    S(move('p0', 'red_0'), g.after(c.at('red_0', 54), c.turn(1))),
    S(roll('p1', 3), g.none()), // blue has nothing movable and passes
    S(roll('p0', 2), g.after(c.movable('red_0', 'red_1'))),
    S(move('p0', 'red_1'), g.after(c.at('red_1', 57), c.last('finished'), c.turn(1))),
  ] });
  for (const [color, last] of [['red', 50], ['blue', 11], ['yellow', 24], ['green', 37]] as Array<[Color, number]>) {
    const colors: Color[] = color === 'red' ? R2 : ['red', color];
    const pi = color === 'red' ? 0 : 1;
    add({ name: `exact finish: ${color} from its last ring cell ${last} with a 6 reaches 57 (and F: 5 reaches 56)`, tags: ['finish', `colour:${color}`], rules: 'default', colors, setup: { currentTurn: pi, positions: { [pi]: [last] } }, steps: [
      S(roll(`p${pi}`, 6), g.after(c.movable(`${color}_0`, `${color}_1`, `${color}_2`, `${color}_3`))),
      S(move(`p${pi}`, `${color}_0`), g.after(c.at(`${color}_0`, 57), c.last('finished'), c.turn(pi))),
    ] });
  }
  add({ name: 'F: red at 50 rolls 5 and stops at 56, unfinished', tags: ['finish'], rules: 'default', colors: R2, setup: { positions: { 0: [50] } }, steps: [
    S(roll('p0', 5), g.after(c.movable('red_0'))),
    S(move('p0', 'red_0'), g.after(c.at('red_0', 56), c.turn(1), c.unfinished('red_0'))),
  ] });
  add({ name: 'overshoot rejected: red_0 at 55 cannot move 3, red_1 can', tags: ['finish', 'rejection'], rules: 'default', colors: R2, setup: { positions: { 0: [55, 10] } }, steps: [
    S(roll('p0', 3), g.after(c.movable('red_1'))),
    S(move('p0', 'red_0'), g.rejected('Token cannot move')),
    S(move('p0', 'red_1'), g.after(c.at('red_1', 13))),
  ] });
  add({ name: 'overshoot passes the turn when nothing else can move (red at 55 rolls 3)', tags: ['finish'], rules: 'default', colors: R2, setup: { positions: { 0: [55] } }, steps: [
    S(roll('p0', 3), g.after(c.turn(1), c.movable(), c.diceNull())),
  ] });

  // ── capture and safe squares ──────────────────────────────────────────────
  add({ name: 'CAP1: capture on a non-safe cell sends the token to base and grants an extra roll', tags: ['capture', 'rule:captureGrantsExtraRoll'], rules: 'default', colors: R2, setup: { positions: { 0: [5], 1: [9, 8] } }, steps: [
    S(roll('p0', 4), g.after(c.movable('red_0'))),
    S(move('p0', 'red_0'), g.after(c.at('blue_0', -1), c.at('blue_1', 8), c.at('red_0', 9), c.last(CAPTURED, { playerId: 'p0', tokenId: 'red_0', capturedTokenId: 'blue_0' }), c.turn(0))),
  ] });
  add({ name: 'capture without an extra roll when captureGrantsExtraRoll is off', tags: ['capture', 'rule:captureGrantsExtraRoll'], rules: { captureGrantsExtraRoll: false }, colors: R2, setup: { positions: { 0: [5], 1: [9] } }, steps: [
    S(roll('p0', 4), g.none()), S(move('p0', 'red_0'), g.after(c.at('blue_0', -1), c.turn(1), c.last(CAPTURED))),
  ] });
  add({ name: 'CAP2: no capture on safe square 8; both tokens stay and the turn passes', tags: ['capture', 'safe'], rules: 'default', colors: R2, setup: { positions: { 0: [5], 1: [-1, 8] } }, steps: [
    S(roll('p0', 3), g.none()),
    S(move('p0', 'red_0'), g.after(c.at('blue_1', 8), c.at('red_0', 8), c.last('moved', { from: 5, to: 8 }), c.turn(1))),
  ] });
  for (const sq of [0, 8, 13, 21, 26, 34, 39, 47]) {
    // mover: red from sq-3, except square 0 (red never reaches it from the ring): blue from 50 with a 2
    const useBlue = sq === 0;
    const colors = R2;
    add({ name: `no capture on safe square ${sq}`, tags: ['safe', 'capture'], rules: 'default', colors,
      setup: useBlue ? { currentTurn: 1, positions: { 0: [0], 1: [50] } } : { positions: { 0: [sq - 3], 1: [sq] } }, steps: [
        S(roll(useBlue ? 'p1' : 'p0', useBlue ? 2 : 3), g.none()),
        S(move(useBlue ? 'p1' : 'p0', useBlue ? 'blue_0' : 'red_0'), g.after(c.last('moved'), c.at(useBlue ? 'red_0' : 'blue_0', sq))),
      ] });
  }
  add({ name: 'safeSquares override [9]: 9 becomes safe and 8 stops being safe', tags: ['safe', 'rule:safeSquares'], rules: { safeSquares: [9] }, colors: R2, setup: { positions: { 0: [5], 1: [9] } }, steps: [
    S(roll('p0', 4), g.none()), S(move('p0', 'red_0'), g.after(c.at('blue_0', 9), c.last('moved'))),
  ] });
  add({ name: 'safeSquares override [9]: former safe square 8 now allows a capture', tags: ['safe', 'rule:safeSquares'], rules: { safeSquares: [9] }, colors: R2, setup: { positions: { 0: [5], 1: [8] } }, steps: [
    S(roll('p0', 3), g.none()), S(move('p0', 'red_0'), g.after(c.at('blue_0', -1), c.last(CAPTURED))),
  ] });
  add({ name: 'Q6 MULTI: two opponent tokens on one cell are both captured, lastEvent names the later one', tags: ['Q6', 'capture'], rules: 'default', colors: R3, setup: { positions: { 0: [5], 1: [9], 2: [9] } }, steps: [
    S(roll('p0', 4), g.none()),
    S(move('p0', 'red_0'), g.after(c.at('blue_0', -1), c.at('yellow_0', -1), c.last(CAPTURED, { capturedTokenId: 'yellow_0' }), c.turn(0))),
  ] });

  // ── stacks (STACK1 to STACK3, E, Q7) ──────────────────────────────────────
  add({ name: 'STACK1 CLASSIC: landing on your own token makes a stack and reports stacked', tags: ['stack', 'rule:stackActivatesSafeZone'], rules: 'classic', colors: R2, setup: { positions: { 0: [5, 9] } }, steps: [
    S(roll('p0', 4), g.none()),
    S(move('p0', 'red_0'), g.after(c.at('red_0', 9), c.last('stacked', { position: 9, stackSize: 2 }))),
  ] });
  add({ name: 'STACK2 CLASSIC: an opponent stack on the destination blocks the move', tags: ['stack', 'rule:stackBlocksPath'], rules: 'classic', colors: R2, setup: { positions: { 0: [5, 20], 1: [9, 9] } }, steps: [
    S(roll('p0', 4), g.after(c.movable('red_1'))),
    S(move('p0', 'red_0'), g.rejected('Token cannot move')),
  ] });
  add({ name: 'stackBlocksPath: an opponent stack in the PATH (not the destination) blocks the move', tags: ['stack', 'rule:stackBlocksPath'], rules: 'classic', colors: R2, setup: { positions: { 0: [5, 20], 1: [7, 7] } }, steps: [
    S(roll('p0', 4), g.after(c.movable('red_1'))),
  ] });
  add({ name: 'E: stack blocking across the wrap (yellow at 49 rolls 6 through a blue stack at 51)', tags: ['stack', 'wrap', 'rule:stackBlocksPath'], rules: 'classic', colors: R3, setup: { currentTurn: 2, positions: { 1: [51, 51], 2: [49] } }, steps: [
    S(roll('p2', 6), g.after(c.movableLacks('yellow_0'), c.movableCount(3))),
  ] });
  add({ name: 'E (control): the same wrap without stackBlocksPath is not blocked', tags: ['stack', 'wrap', 'rule:stackBlocksPath'], rules: 'default', colors: R3, setup: { currentTurn: 2, positions: { 1: [51, 51], 2: [49] } }, steps: [
    S(roll('p2', 6), g.after(c.movableCount(4))),
  ] });
  const stack3 = (name: string, rules: RulesSel, tags: string[], after: Step['guard'], roll4: Step['guard']): Spec => ({
    name, tags, rules, colors: R2, setup: { positions: { 0: [5, 20], 1: [9, 9] } }, steps: [S(roll('p0', 4), roll4), S(move('p0', 'red_0'), after)],
  });
  add(stack3('Q7 STACK3: zone on, block off - both opponent stack tokens are captured anyway', { stackActivatesSafeZone: true, stackBlocksPath: false }, ['Q7', 'stack', 'rule:stackActivatesSafeZone', 'rule:stackBlocksPath'],
    g.after(c.at('blue_0', -1), c.at('blue_1', -1), c.last(CAPTURED)), g.after(c.movable('red_0', 'red_1'))));
  add(stack3('STACK3: zone off, block off - both captured', { stackActivatesSafeZone: false, stackBlocksPath: false }, ['stack', 'rule:stackActivatesSafeZone', 'rule:stackBlocksPath'],
    g.after(c.at('blue_0', -1), c.at('blue_1', -1)), g.after(c.movable('red_0', 'red_1'))));
  add({ ...stack3('STACK3: zone on, block on - red_0 is not movable and cannot be moved', { stackActivatesSafeZone: true, stackBlocksPath: true }, ['stack', 'rule:stackActivatesSafeZone', 'rule:stackBlocksPath'],
    g.rejected('Token cannot move'), g.after(c.movable('red_1'))) });
  add({ name: 'stackActivatesSafeZone: own stack of two on a non-safe cell (zone on, block off)', tags: ['stack', 'rule:stackActivatesSafeZone'], rules: { stackActivatesSafeZone: true }, colors: R2, setup: { positions: { 0: [9, 9], 1: [5] } }, steps: [
    S(roll('p0', 2), g.none()), S(move('p0', 'red_0'), g.after(c.at('red_0', 11), c.last('moved'))),
  ] });

  // ── sixes, extra rolls, finishing ─────────────────────────────────────────
  add({ name: 'three sixes forfeit: a third six is discarded, the counter resets and the turn passes', tags: ['sixes', 'rule:maxConsecutiveSixes'], rules: 'default', colors: R2, setup: { positions: { 0: [5] }, consecutiveSixes: 2 }, steps: [
    S(roll('p0', 6), g.after(c.sixes(0), c.diceNull(), c.turn(1), c.movable(), c.last('rolled', { playerId: 'p0', dice: 6 }))),
  ] });
  add({ name: 'maxConsecutiveSixes 2: the second six forfeits', tags: ['sixes', 'rule:maxConsecutiveSixes'], rules: { maxConsecutiveSixes: 2 }, colors: R2, setup: { positions: { 0: [5] }, consecutiveSixes: 1 }, steps: [
    S(roll('p0', 6), g.after(c.sixes(0), c.diceNull(), c.turn(1))),
  ] });
  add({ name: 'six grants an extra roll (default)', tags: ['sixes', 'rule:sixGrantsExtraRoll'], rules: 'default', colors: R2, setup: { positions: { 0: [5] } }, steps: [
    S(roll('p0', 6), g.none()), S(move('p0', 'red_0'), g.after(c.turn(0), c.sixes(1), c.at('red_0', 11))),
  ] });
  add({ name: 'sixGrantsExtraRoll off: a six passes the turn', tags: ['sixes', 'rule:sixGrantsExtraRoll'], rules: { sixGrantsExtraRoll: false }, colors: R2, setup: { positions: { 0: [5] } }, steps: [
    S(roll('p0', 6), g.none()), S(move('p0', 'red_0'), g.after(c.turn(1), c.at('red_0', 11))),
  ] });
  add({ name: 'finishGrantsExtraRoll off (default): finishing with a non-six passes the turn', tags: ['finish', 'rule:finishGrantsExtraRoll'], rules: 'default', colors: R3, setup: { positions: { 0: [57, 57, 57, 55] } }, steps: [
    S(roll('p0', 2), g.none()), S(move('p0', 'red_3'), g.after(c.last('finished'), c.rank(0, 1), c.turn(1), c.over(false))),
  ] });
  add({ name: 'finishGrantsExtraRoll on: finishing with a non-six keeps the turn', tags: ['finish', 'rule:finishGrantsExtraRoll'], rules: { finishGrantsExtraRoll: true }, colors: R3, setup: { positions: { 0: [57, 57, 57, 55] } }, steps: [
    S(roll('p0', 2), g.none()), S(move('p0', 'red_3'), g.after(c.last('finished'), c.rank(0, 1), c.turn(0))),
  ] });
  add({ name: 'Q3 C1/C2: a player who finishes on a six keeps the turn, then the next roll has nothing to move and passes', tags: ['Q3', 'finish', 'sixes'], rules: 'default', colors: R3, setup: { positions: { 0: [57, 57, 57, 50] } }, steps: [
    S(roll('p0', 6), g.none()),
    S(move('p0', 'red_3'), g.after(c.last('finished'), c.rank(0, 1), c.turn(0), c.over(false))),
    S(roll('p0', 3), g.after(c.turn(1), c.movable(), c.last('rolled', { playerId: 'p0', dice: 3 }))),
  ] });
  add({ name: 'tokensPerPlayer 2: a six lets either of the two tokens leave base', tags: ['rule:tokensPerPlayer'], rules: { tokensPerPlayer: 2 }, colors: R2, setup: { tokensPerPlayer: 2 }, steps: [
    S(roll('p0', 6), g.after(c.movable('red_0', 'red_1'))),
  ] });

  // ── turn order and ranks ──────────────────────────────────────────────────
  add({ name: 'finished players are skipped in the turn order', tags: ['turn', 'rank'], rules: 'default', colors: R3, setup: { currentTurn: 1, positions: { 0: [57, 57, 57, 57], 1: [5], 2: [20] }, ranks: { 0: 1 }, winners: ['p0'] }, steps: [
    S(roll('p1', 2), g.none()), S(move('p1', 'blue_0'), g.after(c.turn(2))),
    S(roll('p2', 2), g.none()), S(move('p2', 'yellow_0'), g.after(c.turn(1))),
  ] });
  add({ name: 'WIN: two players, last token finishes, game over, winners and ranks in order', tags: ['win', 'rank'], rules: 'default', colors: R2, setup: { positions: { 0: [57, 57, 57, 56] } }, steps: [
    S(roll('p0', 1), g.none()),
    S(move('p0', 'red_3'), g.after(c.over(true), c.winners('p0', 'p1'), c.rank(0, 1), c.rank(1, 2), c.last('finished'))),
  ] });
  add({ name: 'ranks with three players: second and third finishers', tags: ['win', 'rank'], rules: 'default', colors: R3, setup: { currentTurn: 1, positions: { 0: [57, 57, 57, 57], 1: [57, 57, 57, 56] }, ranks: { 0: 1 }, winners: ['p0'] }, steps: [
    S(roll('p1', 1), g.none()),
    S(move('p1', 'blue_3'), g.after(c.over(true), c.winners('p0', 'p1', 'p2'), c.rank(1, 2), c.rank(2, 3))),
  ] });
  add({ name: 'ranks with four players: third and fourth finishers', tags: ['win', 'rank'], rules: 'default', colors: R4, setup: { currentTurn: 2, positions: { 0: [57, 57, 57, 57], 1: [57, 57, 57, 57], 2: [57, 57, 57, 56] }, ranks: { 0: 1, 1: 2 }, winners: ['p0', 'p1'] }, steps: [
    S(roll('p2', 1), g.none()),
    S(move('p2', 'yellow_3'), g.after(c.over(true), c.winners('p0', 'p1', 'p2', 'p3'), c.rank(2, 3), c.rank(3, 4))),
  ] });
  add({ name: 'ranks with four players: the first finisher with others still playing', tags: ['win', 'rank'], rules: 'default', colors: R4, setup: { positions: { 0: [57, 57, 57, 56] } }, steps: [
    S(roll('p0', 1), g.none()), S(move('p0', 'red_3'), g.after(c.rank(0, 1), c.over(false), c.winners('p0'), c.turn(1))),
  ] });

  // ── removePlayer ──────────────────────────────────────────────────────────
  add({ name: 'REMOVE: four players, currentTurn 2: remove the current player p2, then an earlier player p0', tags: ['remove'], rules: 'default', colors: R4, setup: { currentTurn: 2 }, steps: [
    S(remove('p2'), g.after(c.ids('p0', 'p1', 'p3'), c.turn(2), c.diceNull())),
    S(remove('p0'), g.after(c.ids('p1', 'p3'), c.turn(1))),
  ] });
  add({ name: 'remove a later player: the current turn index does not move', tags: ['remove'], rules: 'default', colors: R4, setup: { currentTurn: 0 }, steps: [
    S(remove('p3'), g.after(c.ids('p0', 'p1', 'p2'), c.turn(0))),
  ] });
  add({ name: 'remove the current player while a die is pending clears the die', tags: ['remove'], rules: 'default', colors: R3, setup: { positions: { 0: [5] } }, steps: [
    S(roll('p0', 2), g.after(c.movable('red_0'))),
    S(remove('p0'), g.after(c.ids('p1', 'p2'), c.diceNull(), c.movable(), c.turn(0))),
  ] });

  // ── rejections, in precedence order ───────────────────────────────────────
  add({ name: 'rejection: roll_first (move before any roll)', tags: ['rejection'], rules: 'default', colors: R2, setup: { positions: { 0: [5] } }, steps: [S(move('p0', 'red_0'), g.rejected('Roll first'))] });
  add({ name: 'rejection: already_rolled (roll while a die is pending)', tags: ['rejection'], rules: 'default', colors: R2, setup: { positions: { 0: [5] } }, steps: [
    S(roll('p0', 2), g.none()), S(roll('p0', 3), g.rejected('Already rolled')),
  ] });
  add({ name: 'rejection: not_your_turn (other player rolls)', tags: ['rejection'], rules: 'default', colors: R2, setup: {}, steps: [S(roll('p1', 3), g.rejected('Not your turn'))] });
  add({ name: 'rejection: not_your_turn (unknown player moves)', tags: ['rejection'], rules: 'default', colors: R2, setup: { positions: { 0: [5] } }, steps: [
    S(roll('p0', 2), g.none()), S(move('ghost', 'red_0'), g.rejected('Not your turn')),
  ] });
  add({ name: 'precedence: not_your_turn beats already_rolled', tags: ['rejection'], rules: 'default', colors: R2, setup: { positions: { 0: [5] } }, steps: [
    S(roll('p0', 2), g.none()), S(roll('p1', 3), g.rejected('Not your turn')),
  ] });
  add({ name: 'precedence: not_your_turn beats roll_first', tags: ['rejection'], rules: 'default', colors: R2, setup: {}, steps: [S(move('p1', 'blue_0'), g.rejected('Not your turn'))] });
  add({ name: 'rejection: token_cannot_move (unknown token id)', tags: ['rejection'], rules: 'default', colors: R2, setup: { positions: { 0: [5] } }, steps: [
    S(roll('p0', 2), g.none()), S(move('p0', 'red_9'), g.rejected('Token cannot move')),
  ] });
  add({ name: "rejection: token_cannot_move (an opponent's token id)", tags: ['rejection'], rules: 'default', colors: R2, setup: { positions: { 0: [5], 1: [9] } }, steps: [
    S(roll('p0', 2), g.none()), S(move('p0', 'blue_0'), g.rejected('Token cannot move')),
  ] });
  add({ name: 'rejection: token_cannot_move (token in base without a six)', tags: ['rejection'], rules: 'default', colors: R2, setup: { positions: { 0: [5] } }, steps: [
    S(roll('p0', 2), g.none()), S(move('p0', 'red_1'), g.rejected('Token cannot move')),
  ] });
  add({ name: 'rejection: game_over for roll and move, and game_over beats not_your_turn', tags: ['rejection', 'win'], rules: 'default', colors: R2, setup: { positions: { 0: [57, 57, 57, 56] } }, steps: [
    S(roll('p0', 1), g.none()), S(move('p0', 'red_3'), g.after(c.over(true))),
    S(roll('p0', 3), g.rejected('Game is over')),
    S(roll('p1', 3), g.rejected('Game is over')),
    S(move('p0', 'red_0'), g.rejected('Game is over')),
  ] });

  // ── Q4 / Q5: the fixed board ──────────────────────────────────────────────
  add({ name: 'Q4 homeStraightLen is ignored: with an override of 4 the stretch is still 5 cells (red 50 plus 5 is 56)', tags: ['Q4'], rules: { homeStraightLen: 4 }, oracleRules: 'default', note: 'The original engine honours homeStraightLen only partly; the package ignores the override. This vector is the standard board.', colors: R2, setup: { positions: { 0: [50] } }, steps: [
    S(roll('p0', 5), g.none()), S(move('p0', 'red_0'), g.after(c.at('red_0', 56), c.turn(1))),
  ] });
  add({ name: 'Q4 homeStraightLen 6 is ignored: red 50 plus 6 finishes at 57', tags: ['Q4'], rules: { homeStraightLen: 6 }, oracleRules: 'default', note: 'See the other Q4 vector.', colors: R2, setup: { positions: { 0: [50] } }, steps: [
    S(roll('p0', 6), g.none()), S(move('p0', 'red_0'), g.after(c.at('red_0', 57), c.last('finished'))),
  ] });
  add({ name: 'Q5 boardSize is ignored: with an override of 60 the ring is still 52 cells (blue 50 plus 4 is 2)', tags: ['Q5'], rules: { boardSize: 60 }, oracleRules: 'default', note: 'The package ignores boardSize overrides. This vector is the standard board.', colors: ['red', 'blue'], setup: { currentTurn: 1, positions: { 1: [50] } }, steps: [
    S(roll('p1', 4), g.none()), S(move('p1', 'blue_0'), g.after(c.at('blue_0', 2))),
  ] });

  return out;
}
