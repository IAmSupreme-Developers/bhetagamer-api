import type { BallColor } from './constants';

/** One ball. `index` and `color` are the wire fields the apps already use; `id` is the fixed name (y1..y7, r1..r7, b, w). */
export interface PoolBall {
  id: string;
  index: number;
  color: BallColor;
  x: number;
  y: number;
  inHole: boolean;
  /** Always `!inHole`. Kept because apps already read it. */
  visible: boolean;
}

export type Group = 'red' | 'yellow';

export interface PoolPlayer {
  /** The group this player must pot, null until the first coloured ball goes in. */
  group: Group | null;
  /** Balls potted in the match (a wrong-colour pot counts for the opponent). */
  score: number;
}

/** The whole state of a match. Plain JSON, never mutated. `balls` is always in the canonical order (index 0..15). */
export interface PoolState {
  balls: PoolBall[];
  /** Whose shot it is: 0 or 1. */
  turn: 0 | 1;
  players: [PoolPlayer, PoolPlayer];
  /** The player to shoot may place the cue ball. */
  ballInHand: boolean;
  /** The last shot was a foul. */
  foul: boolean;
  gameOver: boolean;
  winner: 0 | 1 | null;
}

export interface PoolConfig {
  /** Seconds-in-ms the player to shoot has before the AFK timeout. */
  afkTimeoutMs: number;
  /** When the AFK warning is sent (ms after the turn starts). */
  afkWarnMs: number;
  /** Automatic shots played for an AFK player in a row before the match is forfeited (0 = forfeit at the first timeout). */
  maxAutoShots: number;
}

export interface Shot {
  power: number;
  /** Radians, 0 = towards +x, counter-clockwise on a y-down table as Math.cos/sin give it. */
  rotation: number;
  /** Where to put the cue ball first. Used only when the state has ball in hand and the spot is legal. */
  cue?: { x: number; y: number };
}

/** One recorded instant of a shot, for replays. */
export interface TrajectoryFrame {
  t: number; // seconds since the shot started
  balls: { index: number; x: number; y: number }[];
  pocketed?: number[]; // ball indices that dropped exactly on this frame
}

export type PoolEvent =
  | { type: 'first_hit'; color: BallColor }
  | { type: 'pot'; id: string; index: number; color: BallColor }
  | { type: 'group_assigned'; player: 0 | 1; group: Group }
  | { type: 'foul' }
  | { type: 'game_over'; winner: 0 | 1 };

export interface ShotOutcome {
  foul: boolean;
  gameWon: boolean;
  winner: 0 | 1 | null;
  switchTurn: boolean;
}
