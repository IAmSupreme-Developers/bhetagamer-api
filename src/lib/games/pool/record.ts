import { RULES_VERSION, buildMatchRecord } from '@beta-gamer/pool';
import type { PoolAction } from '@beta-gamer/pool';
import type { PoolGameData } from './types';

/** Log an ending the handlers decide (resign, AFK forfeit) so the record says how the match ended. Set it on the room BEFORE saving. */
export function endingAction(gd: Pick<PoolGameData, 'playerIds'>, loserId: string, kind: 'afk' | 'resign' | 'leave'): PoolAction {
  const player: 0 | 1 = gd.playerIds[0] === loserId ? 0 : 1;
  return kind === 'afk' ? { type: 'afk' } : { type: kind, player };
}

/**
 * What the tenant is sent with `game.ended` so it can keep the match (the server keeps nothing): every action in order (`moves`), how
 * the match started (`setup`), the final board with a summary of each shot (`snapshot`) and the rules version, built by
 * @beta-gamer/pool by replaying the actions. If the stored actions are not a legal game, falls back to what the room holds.
 *
 * A disconnect forfeit is reported by GameStateManager before the game's own code can log it, so that record ends without a result;
 * `game.ended`'s `result` still carries the winner and reason.
 */
export function matchRecordOf(gd: Partial<PoolGameData>): Record<string, unknown> {
  if (gd.setup && gd.actions) {
    const built = buildMatchRecord({ config: gd.setup.config }, gd.actions);
    if (built.ok) return { moves: built.record.moves, setup: { players: gd.setup.players, ...built.record.setup }, snapshot: built.record.snapshot, rulesVersion: built.record.rulesVersion };
    console.error(`[pool] the stored actions are not a legal game (${built.reason} at action ${built.at}); sending the room's own state`);
  }
  return {
    moves: gd.actions ?? [],
    ...(gd.setup ? { setup: gd.setup } : {}),
    snapshot: { ballPositions: gd.ballPositions, turn: gd.turn, playerGroups: gd.playerGroups, scores: gd.scores, result: null },
    rulesVersion: RULES_VERSION,
  };
}
