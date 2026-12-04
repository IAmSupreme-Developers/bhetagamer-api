/**
 * Regenerates vectors/connect4.json: hand-written edge cases plus seeded random games on several board
 * sizes, every step recorded with its expected result. Run: pnpm gen:vectors
 *
 * Vectors are DATA, readable from any language. Never edit the JSON to make a test pass: if a vector must
 * change, legal-move semantics changed and that needs a major version bump.
 */
import { writeFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { applyMove, initialState, legalMoves, status } from '../src/index';
import type { C4State } from '../src/index';
import { fromRows, mulberry32, swapColors } from '../test/helpers';

type Expect =
  | { ok: true; state: C4State; status: ReturnType<typeof status>; landing: { column: number; row: number; index: number } }
  | { ok: false; reason: string };
type Vector = { name: string; state: C4State; move: unknown; expect: Expect };

function vector(name: string, state: C4State, move: unknown): Vector {
  const result = applyMove(state, move as { column: number });
  return {
    name,
    state,
    move,
    expect: result.ok
      ? {
          ok: true,
          state: result.state,
          status: status(result.state),
          landing: { column: result.events[0]!.column, row: result.events[0]!.row, index: result.events[0]!.index },
        }
      : { ok: false, reason: result.reason },
  };
}

const vectors: Vector[] = [];
const std = initialState();

// Basics.
vectors.push(vector('first move, left edge', std, { column: 0 }));
vectors.push(vector('first move, middle', std, { column: 3 }));
vectors.push(vector('first move, right edge', std, { column: 6 }));
vectors.push(vector('yellow replies on top of red', fromRows(['.......', '.......', '.......', '.......', '.......', '...R...'], 'yellow'), { column: 3 }));
vectors.push(vector('red stacks a third disc', fromRows(['.......', '.......', '.......', '...Y...', '...R...', '...Y...'], 'red'), { column: 3 }));
vectors.push(vector('disc lands on the top row of a nearly full column', fromRows(['.......', 'Y......', 'R......', 'Y......', 'R......', 'Y......'], 'red'), { column: 0 }));

// Rejections.
vectors.push(vector('column full', fromRows(['R......', 'Y......', 'R......', 'Y......', 'R......', 'Y......'], 'red'), { column: 0 }));
for (const bad of [-1, 7, 100, 1.5, Number.NaN, '3', null, undefined, true]) {
  vectors.push(vector(`bad column ${String(bad)}`, std, { column: bad }));
}
vectors.push(vector('missing move object', std, undefined));
vectors.push(vector('move is a bare number', std, 3));

// A win in each direction, for both discs.
const pictures: Array<{ name: string; rows: string[]; column: number }> = [
  { name: 'horizontal', rows: ['.......', '.......', '.......', '.......', '.......', 'RRR....'], column: 3 },
  { name: 'horizontal gap in the middle', rows: ['.......', '.......', '.......', '.......', '.......', 'RR.R...'], column: 2 },
  { name: 'vertical', rows: ['.......', '.......', 'R......', 'R......', 'R......', 'YYY....'], column: 0 },
  { name: 'down-right diagonal', rows: ['.......', '.......', 'R......', 'YR.....', 'YYR....', 'YYY....'], column: 3 },
  { name: 'down-left diagonal', rows: ['.......', '.......', '...R...', '..RY...', '.RYY...', '.YYY...'], column: 0 },
  { name: 'five in a row, first four are reported', rows: ['.......', '.......', '.......', '.......', '.......', 'RR.RR..'], column: 2 },
  { name: 'horizontal and vertical at once, row is reported', rows: ['.......', '.......', 'RRR....', 'YYYR...', 'YYYR...', 'YYYR...'], column: 3 },
];
for (const p of pictures) {
  vectors.push(vector(`red wins: ${p.name}`, fromRows(p.rows, 'red'), { column: p.column }));
  vectors.push(vector(`yellow wins: ${p.name}`, fromRows(swapColors(p.rows), 'yellow'), { column: p.column }));
}
vectors.push(vector('three in a row is not a win', fromRows(['.......', '.......', '.......', '.......', '.......', 'RR.....'], 'red'), { column: 2 }));

// Game over.
vectors.push(vector('move after a horizontal win', fromRows(['.......', '.......', '.......', '.......', '.......', 'RRRR...'], 'yellow'), { column: 5 }));
vectors.push(vector('move after a vertical win', fromRows(['.......', '.......', 'Y......', 'Y......', 'Y......', 'Y.RR...'], 'red'), { column: 4 }));

// Variants.
vectors.push(vector('3 x 3, win length 3: draw on the last disc', fromRows(['.RY', 'YRR', 'RYY'], 'red', 3), { column: 0 }));
vectors.push(vector('3 x 3, win length 3: win on the last disc, row before column', fromRows(['.RR', 'RYY', 'RYY'], 'red', 3), { column: 0 }));
vectors.push(vector('3 x 3, win length 3: move after a draw', fromRows(['RRY', 'YRR', 'RYY'], 'yellow', 3), { column: 0 }));
vectors.push(vector('4 x 4, win length 3: vertical win', fromRows(['....', 'R...', 'R...', 'Y...'], 'red', 3), { column: 0 }));
vectors.push(vector('4 x 4, win length 3: three in a row is a win', fromRows(['....', '....', '....', 'RR..'], 'red', 3), { column: 2 }));
vectors.push(vector('6 x 7, win length 5: four is not enough', fromRows(['.......', '.......', '.......', '.......', '.......', 'RRR....'], 'red', 5), { column: 3 }));
vectors.push(vector('6 x 7, win length 5: five wins', fromRows(['.......', '.......', '.......', '.......', '.......', 'RRRR...'], 'red', 5), { column: 4 }));
vectors.push(vector('3 x 7, win length 4: only sideways wins', fromRows(['.......', '.......', 'RRR....'], 'red', 4), { column: 3 }));
vectors.push(vector('5 x 5, win length 4: drop', initialState({ rows: 5, cols: 5 }), { column: 4 }));
vectors.push(vector('5 x 5: column 5 is out of range', initialState({ rows: 5, cols: 5 }), { column: 5 }));
vectors.push(vector('8 x 9: drop in the last column', initialState({ rows: 8, cols: 9 }), { column: 8 }));
vectors.push(vector('1 x 4: only a row exists', fromRows(['RRR.'], 'red', 4), { column: 3 }));

// Seeded random games: record every step.
const sizes: Array<{ rows: number; cols: number; winLength: number; games: number }> = [
  { rows: 6, cols: 7, winLength: 4, games: 8 },
  { rows: 5, cols: 5, winLength: 4, games: 3 },
  { rows: 4, cols: 4, winLength: 3, games: 3 },
  { rows: 3, cols: 7, winLength: 4, games: 2 },
  { rows: 8, cols: 9, winLength: 4, games: 1 },
  { rows: 6, cols: 7, winLength: 3, games: 2 },
];
let seed = 0;
for (const size of sizes) {
  for (let g = 0; g < size.games; g++) {
    seed++;
    const rand = mulberry32(seed);
    let state = initialState({ rows: size.rows, cols: size.cols, winLength: size.winLength });
    let step = 0;
    while (!status(state).over) {
      const moves = legalMoves(state);
      const pick = moves[Math.floor(rand() * moves.length)]!;
      vectors.push(vector(`random ${size.rows}x${size.cols}/${size.winLength} game ${seed} step ${++step}`, state, pick));
      const result = applyMove(state, pick);
      if (!result.ok) throw new Error('recorder produced an illegal move');
      state = result.state;
    }
  }
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version as string;
const head = [
  '{',
  ' "game": "connect4",',
  ` "rulesVersion": ${JSON.stringify(version)},`,
  ' "description": "Each vector applies one move to one state. state: { rows, cols, winLength, board (row-major, index = row * cols + col, row 0 on top, entries red | yellow | null), turn }. move: { column }. expect is { ok: true, state, status, landing } or { ok: false, reason }. Any implementation in any language can run these.",',
  ' "vectors": [',
];
const body = vectors.map((v) => '  ' + JSON.stringify(v)).join(',\n');
writeFileSync(join(root, 'vectors', 'connect4.json'), [...head, body, ' ]', '}', ''].join('\n'));
console.log(`wrote ${vectors.length} vectors`);
