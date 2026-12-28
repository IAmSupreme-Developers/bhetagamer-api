import { autoShot, canPlaceCue, checkShot, initialState, simulateShot } from '@beta-gamer/pool';
import type { PoolAction, PoolConfig, PoolState, TrajectoryFrame } from '@beta-gamer/pool';
import { buildGameData } from './gameDataUtils';
import type { BallState, PoolGameData, PoolOutcome } from './types';

/** The package's state from what the room holds. The room keeps the wire shape the apps read (ballPositions, playerGroups, scores). */
export function stateOf(gd: PoolGameData): PoolState {
  const rack = initialState().balls;
  return {
    balls: rack.map((r, i) => {
      const b = gd.ballPositions.find(p => p.index === i) ?? gd.ballPositions[i];
      return { id: r.id, index: i, color: r.color, x: b.x, y: b.y, inHole: b.inHole, visible: !b.inHole };
    }),
    turn: gd.turn,
    players: [
      { group: (gd.playerGroups[0] as 'red' | 'yellow' | null) ?? null, score: gd.scores[0] },
      { group: (gd.playerGroups[1] as 'red' | 'yellow' | null) ?? null, score: gd.scores[1] },
    ],
    ballInHand: gd.ballInHand,
    foul: gd.foul,
    gameOver: gd.gameOver,
    winner: gd.gameOver ? (gd.playerIds[0] === gd.winner ? 0 : gd.playerIds[1] === gd.winner ? 1 : null) : null,
  };
}

/** The starting room data: the rack, player 0 to break, the match's config and an empty action log. */
export function initialGameData(playerIds: [string, string], config: PoolConfig): Pick<PoolGameData,
  'ballPositions' | 'turn' | 'foul' | 'ballInHand' | 'playerGroups' | 'scores' | 'gameOver' | 'winner' | 'playerIds' | 'awaitingOutcome' | 'config' | 'autoShots' | 'setup' | 'actions'> {
  const s = initialState();
  return {
    ballPositions: s.balls.map(b => ({ id: b.id, index: b.index, x: b.x, y: b.y, visible: true, inHole: false, color: b.color })),
    turn: 0, foul: false, ballInHand: false, playerGroups: [null, null], scores: [0, 0],
    gameOver: false, winner: null, playerIds, awaitingOutcome: false,
    config, autoShots: {}, setup: { players: playerIds, config }, actions: [],
  };
}

export interface ShotInput { power: unknown; rotation: unknown; cueBallPos?: { x: number; y: number } }

export type PlayResult =
  | { ok: false; error: 'Invalid shot' | 'Invalid cue ball placement' | 'Game is not in progress' }
  | {
      ok: true;
      /** Everything to save on the room (the full data, not a patch). Set it on the room BEFORE anything else reads it. */
      gameData: PoolGameData;
      outcome: PoolOutcome;
      trajectory: TrajectoryFrame[];
      /** The shot as it was played: power cut to the maximum, the cue ball spot when one was used. */
      shot: { power: number; rotation: number; cueBallPos?: { x: number; y: number } };
    };

/**
 * Play one shot for the player whose turn it is: validates it the way the server always has (finite power over 0 and a finite rotation,
 * power cut to the maximum, a ball-in-hand spot checked against the table), runs it on @beta-gamer/pool, and returns the room data to
 * save, the wire outcome and the trajectory. The caller checks the turn and the seat. `auto` marks a shot the server played for an AFK
 * player (it is logged as such and does not reset the player's automatic-shot count).
 */
export function playShot(gd: PoolGameData, playerId: string, input: ShotInput, opts?: { auto?: boolean }): PlayResult {
  if (gd.gameOver) return { ok: false, error: 'Game is not in progress' };
  const checked = checkShot({ power: input.power, rotation: input.rotation });
  if (!checked.ok) return { ok: false, error: 'Invalid shot' };

  const state = stateOf(gd);
  let cueBallPos: { x: number; y: number } | undefined;
  if (gd.ballInHand && input.cueBallPos) {
    if (!canPlaceCue(state, input.cueBallPos)) return { ok: false, error: 'Invalid cue ball placement' };
    cueBallPos = { x: input.cueBallPos.x, y: input.cueBallPos.y };
  }

  const res = simulateShot(state, { power: checked.power, rotation: checked.rotation, ...(cueBallPos ? { cue: cueBallPos } : {}) }, { recordEvery: 3 });
  if (!res.ok) return { ok: false, error: 'Invalid shot' };

  const next = res.state;
  const ballPositions: BallState[] = next.balls.map(b => ({ id: b.id, index: b.index, x: b.x, y: b.y, visible: b.visible, inHole: b.inHole, color: b.color }));
  const outcome: PoolOutcome = {
    switchTurn: res.outcome.switchTurn,
    gameWon: res.outcome.gameWon,
    winner: res.outcome.winner,
    foul: res.outcome.foul,
    ballPositions,
    turn: next.turn,
    ballInHand: next.ballInHand,
    playerGroups: [next.players[0].group, next.players[1].group],
    scores: [next.players[0].score, next.players[1].score],
  };
  const winnerId = next.gameOver && next.winner !== null ? gd.playerIds[next.winner] : null;

  const action: PoolAction = {
    type: 'shot', player: gd.turn, power: checked.power, rotation: checked.rotation,
    ...(cueBallPos && res.placed ? { cue: cueBallPos } : {}),
    ...(opts?.auto ? { auto: true } : {}),
  };
  const autoShots = { ...(gd.autoShots ?? {}) };
  if (opts?.auto) autoShots[playerId] = (autoShots[playerId] ?? 0) + 1;
  else autoShots[playerId] = 0;

  const gameData: PoolGameData = {
    ...buildGameData(outcome, gd, ballPositions, next.gameOver, winnerId),
    autoShots,
    actions: [...(gd.actions ?? []), action],
  };
  return {
    ok: true, gameData, outcome, trajectory: res.trajectory ?? [],
    shot: { power: checked.power, rotation: checked.rotation, ...(cueBallPos ? { cueBallPos } : {}) },
  };
}

/** The shot the server plays for a player who ran out of time (see config.maxAutoShots), from the room's own state. */
export function autoShotFor(gd: PoolGameData): ShotInput {
  const s = autoShot(stateOf(gd));
  return { power: s.power, rotation: s.rotation, ...(s.cue ? { cueBallPos: s.cue } : {}) };
}

/** Can this player have another automatic shot? (The count of automatic shots in a row is below the match's limit.) */
export function mayAutoShoot(gd: PoolGameData, playerId: string): boolean {
  return (gd.autoShots?.[playerId] ?? 0) < (gd.config?.maxAutoShots ?? 0);
}
