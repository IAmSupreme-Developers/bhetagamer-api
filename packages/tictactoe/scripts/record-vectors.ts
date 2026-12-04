/**
 * Regenerates vectors/tictactoe.json: hand-written edge cases plus seeded random games,
 * every step recorded with its expected result. Run: pnpm gen:vectors
 *
 * Vectors are DATA. Never edit the JSON to make a test pass: if a vector must change,
 * legal-move semantics changed and that needs a major version bump.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { applyMove, initialState, legalMoves, status } from '../src/index';
import type { Cell, TttState } from '../src/index';

type Vector = {
  name: string;
  state: TttState;
  move: unknown;
  expect:
    | { ok: true; state: TttState; status: ReturnType<typeof status> }
    | { ok: false; reason: string };
};

const X = 'X' as const;
const O = 'O' as const;
const _ = null;

function board(rows: Cell[]): Cell[] {
  return rows;
}

function vector(name: string, state: TttState, move: unknown): Vector {
  const result = applyMove(state, move as { cell: number });
  return {
    name,
    state,
    move,
    expect: result.ok
      ? { ok: true, state: result.state, status: status(result.state) }
      : { ok: false, reason: result.reason },
  };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const vectors: Vector[] = [];

// Hand-written cases.
vectors.push(vector('first move center', initialState(), { cell: 4 }));
vectors.push(vector('first move corner', initialState(), { cell: 0 }));
vectors.push(vector('O replies after X', { board: board([X, _, _, _, _, _, _, _, _]), turn: O }, { cell: 4 }));
vectors.push(vector('occupied cell', { board: board([X, _, _, _, _, _, _, _, _]), turn: O }, { cell: 0 }));
for (const bad of [-1, 9, 1.5, Number.NaN, '3', null, undefined]) {
  vectors.push(vector(`bad cell ${String(bad)}`, initialState(), { cell: bad }));
}
vectors.push(vector('missing move object', initialState(), undefined));
vectors.push(
  vector('X completes top row', { board: board([X, X, _, O, O, _, _, _, _]), turn: X }, { cell: 2 }),
);
vectors.push(
  vector('O completes diagonal', { board: board([O, X, X, _, O, _, X, _, _]), turn: O }, { cell: 8 }),
);
vectors.push(
  vector('draw on last cell', { board: board([X, O, X, X, O, O, O, X, _]), turn: X }, { cell: 8 }),
);
vectors.push(
  vector('move after X won', { board: board([X, X, X, O, O, _, _, _, _]), turn: O }, { cell: 5 }),
);
vectors.push(
  vector('move after draw', { board: board([X, O, X, X, O, O, O, X, X]), turn: O }, { cell: 0 }),
);

// Every winning line for both marks, completed by the final move.
const lines = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6],
];
for (const mark of [X, O]) {
  const other = mark === X ? O : X;
  for (const line of lines) {
    const b: Cell[] = new Array(9).fill(null);
    b[line[0]!] = mark;
    b[line[1]!] = mark;
    // Park two harmless opposing marks outside the line so the position is realistic.
    const spare = [0, 1, 2, 3, 4, 5, 6, 7, 8].filter((i) => !line.includes(i)).slice(0, 2);
    for (const i of spare) b[i] = other;
    vectors.push(vector(`${mark} wins on line ${line.join('-')}`, { board: b, turn: mark }, { cell: line[2]! }));
  }
}

// Seeded random games: record every step.
for (let seed = 1; seed <= 25; seed++) {
  const rand = mulberry32(seed);
  let state = initialState();
  let step = 0;
  while (!status(state).over) {
    const moves = legalMoves(state);
    const pick = moves[Math.floor(rand() * moves.length)]!;
    vectors.push(vector(`random game ${seed} step ${++step}`, state, pick));
    const result = applyMove(state, pick);
    if (!result.ok) throw new Error('recorder produced an illegal move');
    state = result.state;
  }
}

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'vectors', 'tictactoe.json');
writeFileSync(out, JSON.stringify({ game: 'tictactoe', rulesVersion: '0.1.0', vectors }, null, 1) + '\n');
console.log(`wrote ${vectors.length} vectors to ${out}`);
