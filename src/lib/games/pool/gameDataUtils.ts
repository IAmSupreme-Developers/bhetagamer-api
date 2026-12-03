import type { BallState } from '@/app/games/pool/lib/GameWorld';
import type { PoolGameData, PoolOutcome } from './types';

/** Returns true if the black ball (index 14) has been pocketed */
export function isBlackBallPocketed(ballPositions: BallState[]): boolean {
  const black = ballPositions.find(b => b.index === 14);
  return black ? !black.visible : false;
}

/** Builds a new PoolGameData from an outcome + existing data */
export function buildGameData(
  outcome:       PoolOutcome,
  existing:      PoolGameData,
  ballPositions: BallState[],
  gameOver:      boolean,
  winnerId:      string | null,
): PoolGameData {
  return {
    ballPositions,
    turn:            outcome.turn,
    foul:            outcome.foul,
    ballInHand:      outcome.ballInHand,
    playerGroups:    outcome.playerGroups,
    scores:          outcome.scores,
    gameOver,
    winner:          winnerId,
    playerIds:       existing.playerIds,
    awaitingOutcome: false,
    botDifficulty:   existing.botDifficulty,
  };
}
