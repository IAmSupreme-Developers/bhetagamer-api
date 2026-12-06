/**
 * Regenerates vectors/checkers.json: hand-written edge cases plus seeded random games, each with its expected result.
 * Run: pnpm gen:vectors
 *
 * Vectors are DATA, readable from any language. Never edit the JSON to make a test pass: if a vector must change,
 * legal-move semantics changed and that needs a major version bump.
 */
import { writeFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { applyMove, initialState, legalMoves, status } from '../src/index';
import type { CkMove, CkState } from '../src/index';
import { fromPicture, mulberry32 } from '../test/helpers';

type Expect = { ok: true; state: CkState; status: ReturnType<typeof status> } | { ok: false; reason: string };
type Vector = { name: string; state: CkState; move: unknown; expect: Expect };

function vector(name: string, state: CkState, move: unknown): Vector {
  const result = applyMove(state, move as CkMove);
  return {
    name,
    state,
    move,
    expect: result.ok ? { ok: true, state: result.state, status: status(result.state) } : { ok: false, reason: result.reason },
  };
}

const q = (from: number, to: number): CkMove => ({ from, path: [to], captures: [] });
const vectors: Vector[] = [];
const start = initialState();

// Openings and quiet moves.
vectors.push(vector('red opens 40 to 33', start, q(40, 33)));
vectors.push(vector('red opens 42 to 35', start, q(42, 35)));
vectors.push(vector('red opens 46 to 39', start, q(46, 39)));
vectors.push(vector('black replies 17 to 24', applyAny(start, q(42, 35)), q(17, 24)));
vectors.push(vector('quiet move with the captures field left out', start, { from: 44, path: [37] }));
vectors.push(vector('man move resets the clock', { ...start, halfmoveClock: 30 }, q(42, 35)));

function applyAny(state: CkState, move: CkMove): CkState {
  const r = applyMove(state, move);
  if (!r.ok) throw new Error('recorder setup move was illegal');
  return r.state;
}

// Illegal moves.
vectors.push(vector('moving the opponent\'s piece', start, q(17, 24)));
vectors.push(vector('moving an empty square', start, q(41, 32)));
vectors.push(vector('moving onto an occupied square', start, q(56, 49)));
vectors.push(vector('moving two squares without a capture', start, q(40, 26)));
vectors.push(vector('moving straight, not diagonally', start, q(42, 34)));
vectors.push(vector('a man moving backward', fromPicture(['.b......', '........', '........', '........', '...r....', '........', '........', '........'], 'red'), q(35, 42)));
vectors.push(vector('a quiet move while a capture is available', fromPicture(['.b......', '........', '........', '........', '...b....', '..r.....', '........', 'r.......'], 'red'), q(56, 49)));
vectors.push(vector('a capture without its captures list', fromPicture(['.b......', '........', '........', '........', '...b....', '..r.....', '........', '........'], 'red'), { from: 42, path: [28], captures: [] }));
vectors.push(vector('a forged extra capture', fromPicture(['.b......', '........', '........', '........', '...b....', '..r.....', '........', '........'], 'red'), { from: 42, path: [28], captures: [35, 1] }));
vectors.push(vector('a forged capture on a quiet move', fromPicture(['.b......', '........', '........', '........', '........', '..r.....', '........', '........'], 'red'), { from: 42, path: [33], captures: [1] }));
vectors.push(vector('stopping partway through a chain', fromPicture(['.b......', '........', '.....b..', '........', '...b....', '..r.....', '........', '........'], 'red'), { from: 42, path: [28], captures: [35] }));
for (const [name, move] of [
  ['no move at all', undefined], ['a bare number', 3], ['an empty object', {}], ['from as a string', { from: '42', path: [35] }],
  ['a fractional square', { from: 42.5, path: [35] }], ['a square off the board', { from: 64, path: [35] }], ['an empty path', { from: 42, path: [] }],
  ['captures that is not a list', { from: 42, path: [35], captures: 'x' }], ['the old from/to shape', { from: 42, to: 35 }],
] as Array<[string, unknown]>) {
  vectors.push(vector(`junk move: ${name}`, start, move));
}

// Captures and chains.
const single = fromPicture(['.b......', '........', '........', '........', '...b....', '..r.....', '........', 'r.......'], 'red');
vectors.push(vector('single capture', single, { from: 42, path: [28], captures: [35] }));
vectors.push(vector('capture resets the clock', { ...single, halfmoveClock: 40 }, { from: 42, path: [28], captures: [35] }));
vectors.push(vector('double jump', fromPicture(['.b......', '........', '.....b..', '........', '...b....', '..r.....', '........', '........'], 'red'), { from: 42, path: [28, 14], captures: [35, 21] }));
vectors.push(vector('triple jump', fromPicture(['........', '........', '.....b..', '........', '...b....', '........', '.b......', 'r.......'], 'red'), { from: 56, path: [42, 28, 14], captures: [49, 35, 21] }));
const routes = fromPicture(['.b......', '........', '........', '..b.b...', '........', '..b.b...', '...r....', '........'], 'red');
vectors.push(vector('two routes to one square: left route', routes, { from: 51, path: [33, 19], captures: [42, 26] }));
vectors.push(vector('two routes to one square: right route', routes, { from: 51, path: [37, 19], captures: [44, 28] }));
vectors.push(vector('two routes to one square: mixed up captures', routes, { from: 51, path: [33, 19], captures: [44, 28] }));
vectors.push(vector('capture blocked by an occupied landing square', fromPicture(['........', '........', '........', '....b...', '...b....', '..r.....', '........', '........'], 'red'), { from: 42, path: [28], captures: [35] }));
vectors.push(vector('black captures downward', fromPicture(['........', '........', '.b......', '..r.....', '........', '........', '........', 'r.......'], 'black'), { from: 17, path: [35], captures: [26] }));
vectors.push(vector('capturing the last piece', fromPicture(['........', '........', '........', '........', '...b....', '..r.....', '........', '........'], 'red'), { from: 42, path: [28], captures: [35] }));

// Crowning.
const crownCapture = fromPicture(['........', '..b.b...', '.....r..', '........', '........', '........', '........', 'b.......'], 'red');
vectors.push(vector('capture into the far row crowns and ends the move', crownCapture, { from: 21, path: [3], captures: [12] }));
vectors.push(vector('red crowns on a quiet step', fromPicture(['........', '..r.....', '........', '........', '........', '........', '.b......', '........'], 'red'), q(10, 3)));
vectors.push(vector('black crowns on a quiet step', fromPicture(['........', '........', '.r......', '........', '........', '........', '.....b..', '........'], 'black'), q(53, 60)));

// Kings.
const king = fromPicture(['.b......', '........', '........', '........', '...R....', '........', '........', '........'], 'red');
for (const to of [26, 28, 42, 44]) vectors.push(vector(`king steps to ${to}`, king, q(35, to)));
vectors.push(vector('king step: the clock counts up', { ...king, halfmoveClock: 12 }, q(35, 26)));
const kingCaptures = fromPicture(['........', '........', '........', '..b.b...', '...R....', '..b.b...', '........', '........'], 'red');
for (const [to, cap] of [[17, 26], [21, 28], [49, 42], [53, 44]] as const) vectors.push(vector(`king captures toward ${to}`, kingCaptures, { from: 35, path: [to], captures: [cap] }));
const ring = fromPicture(['........', '..b.b...', '........', '..b.b...', '...R....', '........', '........', '........'], 'red');
vectors.push(vector('king jumps a full circle one way', ring, { from: 35, path: [17, 3, 21, 35], captures: [26, 10, 12, 28] }));
vectors.push(vector('king jumps a full circle the other way', ring, { from: 35, path: [21, 3, 17, 35], captures: [28, 12, 10, 26] }));

// Game ends and the clock.
vectors.push(vector('move after the side to move was blocked in', fromPicture(['........', '........', '........', '........', '........', '..b.....', '.b......', 'r.......'], 'red'), q(56, 49)));
const shuffle = fromPicture(['.B......', '........', '........', '........', '........', '........', '........', '......R.'], 'red');
vectors.push(vector('king shuffle: clock 79 to 80 is a draw', { ...shuffle, halfmoveClock: 79 }, q(62, 55)));
vectors.push(vector('king shuffle: clock 78 to 79 plays on', { ...shuffle, halfmoveClock: 78 }, q(62, 55)));
vectors.push(vector('move after a draw by no progress', { ...shuffle, halfmoveClock: 80 }, q(62, 55)));

// Seeded random games, sampled so the file stays small.
let seed = 0;
for (let g = 0; g < 6; g++) {
  seed++;
  const rand = mulberry32(seed * 31);
  let state = initialState();
  let ply = 0;
  while (!status(state).over) {
    const moves = legalMoves(state);
    const pick = moves[Math.floor(rand() * moves.length)]!;
    ply++;
    if (ply % 5 === 1) vectors.push(vector(`random game ${seed} ply ${ply}`, state, pick));
    state = applyAny(state, pick);
  }
  const last = status(state);
  vectors.push(vector(`random game ${seed}: move after the end (${last.over ? last.reason : 'n/a'})`, state, q(0, 9)));
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version as string;
const head = [
  '{',
  ' "game": "checkers",',
  ` "rulesVersion": ${JSON.stringify(version)},`,
  ' "description": "Each vector applies one move to one state. state: { board (64 entries, row-major, index = row * 8 + col, row 0 on top; each a { player: red | black, type: man | king } or null), turn, halfmoveClock }. move: { from, path, captures }. expect is { ok: true, state, status } or { ok: false, reason }. Any implementation in any language can run these.",',
  ' "vectors": [',
];
const names = new Set<string>();
for (const v of vectors) {
  if (names.has(v.name)) throw new Error(`duplicate vector name: ${v.name}`);
  names.add(v.name);
}
const body = vectors.map((v) => '  ' + JSON.stringify(v)).join(',\n');
writeFileSync(join(root, 'vectors', 'checkers.json'), [...head, body, ' ]', '}', ''].join('\n'));
console.log(`wrote ${vectors.length} vectors`);
