import type { BaseGameData } from '@/lib/game-engine-multi/GameStateManager';
import type { PoolAction, PoolConfig } from '@beta-gamer/pool';

/** One ball as it goes over the wire (the shape the apps have always read, plus the fixed `id`). */
export interface BallState {
  id?: string;
  index: number;
  x: number;
  y: number;
  visible: boolean;
  inHole: boolean;
  color: string;
}

// What a shot meant, sent with its trajectory in `pool:shot:resolved`.
export interface PoolOutcome {
  switchTurn: boolean;
  gameWon: boolean;
  winner: 0 | 1 | null;
  foul: boolean;
  ballPositions: BallState[];
  turn: 0 | 1;
  ballInHand: boolean;                            // next player gets to place cue ball
  playerGroups: [string | null, string | null];   // assigned ball colors per player
  scores: [number, number];                       // balls pocketed per player
}

// Full game state stored on the server per room
export interface PoolGameData extends BaseGameData {
  ballPositions:   BallState[];
  turn:            0 | 1;
  foul:            boolean;
  ballInHand:      boolean;
  playerGroups:    [string | null, string | null];
  scores:          [number, number];
  gameOver:        boolean;
  winner:          string | null;
  playerIds:       [string, string];
  awaitingOutcome: boolean;
  botDifficulty?:  'easy' | 'medium' | 'hard';
  /** AFK timeout, warning and automatic shots of THIS match, decided when it started (see config.ts). */
  config?:         PoolConfig;
  /** Automatic shots in a row per player; a real shot resets it. */
  autoShots?:      Record<string, number>;
  /** How the match started; the record's setup. */
  setup?:          { players: [string, string]; config: PoolConfig };
  /** Every action in order (see @beta-gamer/pool PoolAction); the match record is replayed from this. */
  actions?:        PoolAction[];
}
