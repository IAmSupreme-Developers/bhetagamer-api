/** Shared constants — single source of truth */
export const GAME_W      = 1500;
export const GAME_H      = 825;
export const DELTA       = 1 / 100;
export const BALL_RADIUS = 19;
export const BALL_SIZE   = 38;   // diameter
export const BORDER      = 57;   // cushion width
export const HOLE_RADIUS = 46;

/** Initial ball positions — used by server to seed authoritative board state */
export const INITIAL_BALL_POSITIONS = [
  // yellows (indices 0–6)
  { x: 1022, y: 413 }, { x: 1056, y: 393 }, { x: 1090, y: 452 },
  { x: 1126, y: 354 }, { x: 1126, y: 433 }, { x: 1162, y: 413 }, { x: 1162, y: 491 },
  // reds (indices 7–13)
  { x: 1056, y: 433 }, { x: 1090, y: 374 }, { x: 1126, y: 393 },
  { x: 1126, y: 472 }, { x: 1162, y: 335 }, { x: 1162, y: 374 }, { x: 1162, y: 452 },
  // black (index 14)
  { x: 1090, y: 413 },
  // white (index 15)
  { x: 413,  y: 413 },
] as const;

export const POCKETS = [
  { x: 62,   y: 62  },
  { x: 750,  y: 32  },
  { x: 1435, y: 62  },
  { x: 62,   y: 762 },
  { x: 750,  y: 794 },
  { x: 1435, y: 762 },
] as const;

export const BALL_COLORS = {
  white:  '#FFFFFF',
  yellow: '#FFFF00',
  red:    '#FF0000',
  black:  '#000000',
} as const;

export type BallColor = keyof typeof BALL_COLORS;
