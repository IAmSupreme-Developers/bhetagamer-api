// Rebuilds the 52-cell ring from the documented construction (RED_ARM rotated
// three times with rotate90) and compares it with src/layout.ts.
//   npm run gen:layout            prints the literal ring
//   npm run gen:layout -- --check compares only; exits 1 on a difference
import { LAYOUT_15 } from '../src/layout';

const GRID = 15;
type Cell = [number, number];
const rotate90 = ([r, c]: Cell): Cell => [c, GRID - 1 - r];
const RED_ARM: Cell[] = [
  [6, 1], [6, 2], [6, 3], [6, 4], [6, 5], [5, 6], [4, 6], [3, 6], [2, 6], [1, 6], [0, 6], [0, 7], [0, 8],
];

export function buildRing(): Cell[] {
  const ring: Cell[] = [];
  let arm = RED_ARM;
  for (let i = 0; i < 4; i++) {
    ring.push(...arm);
    arm = arm.map(rotate90);
  }
  return ring;
}

const built = buildRing();
if (process.argv.includes('--check')) {
  const same = JSON.stringify(built) === JSON.stringify(LAYOUT_15.ring);
  console.log(same ? 'layout ring matches RED_ARM + rotate90' : 'MISMATCH between src/layout.ts ring and the rotation construction');
  process.exit(same ? 0 : 1);
} else {
  console.log(JSON.stringify(built));
}
