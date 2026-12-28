import { Chess } from 'chess.js';

export function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}
export function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o as object)) deepFreeze(v); }
  return o;
}

/** A random legal game on raw chess.js: the SAN list and where it ended. */
export function randomGame(seed: number, maxPlies = 120): { sans: string[]; g: Chess } {
  const rnd = lcg(seed);
  const g = new Chess();
  const sans: string[] = [];
  while (!g.isGameOver() && sans.length < maxPlies) {
    const moves = g.moves();
    const san = moves[Math.floor(rnd() * moves.length)]!;
    g.move(san);
    sans.push(san);
  }
  return { sans, g };
}
