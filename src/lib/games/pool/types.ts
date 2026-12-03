import type { TurnOutcome } from '@/app/games/pool/lib/rules';
import type { BallState } from '@/app/games/pool/lib/GameWorld';
import type { BaseGameData } from '@/lib/game-engine-multi/GameStateManager';

// Outcome of a single turn — sent from client to server after physics settle
export interface PoolOutcome extends TurnOutcome {
  ballPositions: BallState[];
  turn:          0 | 1;
  foul:          boolean;
  ballInHand:    boolean;                        // next player gets to place cue ball
  playerGroups:  [string | null, string | null]; // assigned ball colors per player
  scores:        [number, number];               // balls pocketed per player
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
}
