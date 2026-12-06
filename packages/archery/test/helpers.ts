import { applyReady, applyShot, createMatch, resolveArcheryRules, suggestedAim, swayAt, findBow } from '../src/index';
import type { ArcheryState, ArcheryEvent, ShotInput } from '../src/index';

export function mk(cfg: unknown = {}, players: [string, string] = ['a', 'b'], seed = 42): ArcheryState {
  const r = createMatch(players, { seed, nowMs: 0, config: cfg });
  if (!r.ok) throw new Error('create failed');
  return r.state;
}

/** Ready then a perfect-aim shot (aim corrected for sway at the hold time) by whoever's turn it is. */
export function playTurn(s: ArcheryState, t: number, secret = 1, opts: { bow?: string; arrow?: string } = {}): { state: ArcheryState; events: ArcheryEvent[]; t: number } {
  const pid = s.players[s.turn];
  const r1 = applyReady(s, pid, t + s.config.minPauseMs);
  if (!r1.ok) throw new Error('ready ' + r1.reason);
  const bowId = opts.bow ?? 'compound', arrowId = opts.arrow ?? 'aluminium';
  const aim = suggestedAim(s.scene, bowId, arrowId, 1);
  if (!aim) throw new Error('unreachable');
  const holdMs = 1000;
  const sw = swayAt(s.scene, s.turn, findBow(bowId)!, 1, holdMs);
  const input: ShotInput = { bowId, arrowId, yawDeg: aim.yawDeg - sw.yawDeg, pitchDeg: aim.pitchDeg - sw.pitchDeg, draw: 1, holdMs };
  const t2 = t + s.config.minPauseMs + holdMs + 100;
  const r2 = applyShot(r1.state, pid, input, { nowMs: t2, secretSeed: secret });
  if (!r2.ok) throw new Error('shot ' + r2.reason);
  return { state: r2.state, events: [...r1.events, ...r2.events], t: t2 };
}

export { resolveArcheryRules };
