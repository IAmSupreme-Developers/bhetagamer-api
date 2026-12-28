// The table. Numbers are the ones the game has always used (pixels at 1500 x 825, 100 ticks per second).
export const GAME_W = 1500;
export const GAME_H = 825;
export const DELTA = 1 / 100;
export const BALL_RADIUS = 19;
export const BALL_SIZE = 38; // diameter
export const BORDER = 57; // cushion width
export const HOLE_RADIUS = 46;
/** Strongest shot the server accepts (matches the stick's maximum power). */
export const MAX_SHOT_POWER = 75;
/** Safety stop for one shot's simulation, in ticks (200 seconds of table time). */
export const MAX_SHOT_TICKS = 20000;

export type BallColor = 'white' | 'yellow' | 'red' | 'black';

/** The fixed rack, in the one canonical order: 0-6 yellow (y1..y7), 7-13 red (r1..r7), 14 black (b), 15 cue ball (w). */
export const RACK: ReadonlyArray<{ id: string; color: BallColor; x: number; y: number }> = [
  { id: 'y1', color: 'yellow', x: 1022, y: 413 },
  { id: 'y2', color: 'yellow', x: 1056, y: 393 },
  { id: 'y3', color: 'yellow', x: 1090, y: 452 },
  { id: 'y4', color: 'yellow', x: 1126, y: 354 },
  { id: 'y5', color: 'yellow', x: 1126, y: 433 },
  { id: 'y6', color: 'yellow', x: 1162, y: 413 },
  { id: 'y7', color: 'yellow', x: 1162, y: 491 },
  { id: 'r1', color: 'red', x: 1056, y: 433 },
  { id: 'r2', color: 'red', x: 1090, y: 374 },
  { id: 'r3', color: 'red', x: 1126, y: 393 },
  { id: 'r4', color: 'red', x: 1126, y: 472 },
  { id: 'r5', color: 'red', x: 1162, y: 335 },
  { id: 'r6', color: 'red', x: 1162, y: 374 },
  { id: 'r7', color: 'red', x: 1162, y: 452 },
  { id: 'b', color: 'black', x: 1090, y: 413 },
  { id: 'w', color: 'white', x: 413, y: 413 },
];
export const CUE_INDEX = 15;
export const BLACK_INDEX = 14;

export const POCKETS: ReadonlyArray<{ x: number; y: number }> = [
  { x: 62, y: 62 },
  { x: 750, y: 32 },
  { x: 1435, y: 62 },
  { x: 62, y: 762 },
  { x: 750, y: 794 },
  { x: 1435, y: 762 },
];
