// Records vectors/archery.json from the package itself. The file is then FROZEN: test/vectors.test.ts replays it,
// so any later change of behaviour shows up as a failing vector. The independent RK4 check lives in test/oracle.test.ts.
import { writeFileSync, mkdirSync } from 'node:fs';
import {
  applyReady, applyShot, applyTimeout, createMatch, removePlayer, generateScene, simulateShot, swayAt, suggestedAim,
  resolveArcheryRules, findBow, BOWS, ARROWS, RULES_VERSION,
} from '../src/index';
import type { ArcheryState, ShotInput } from '../src/index';

let x = 20261206;
const rnd = () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 4294967296; };

const scenes: any[] = [];
const cfgs: any[] = [{}, { maxWindSpeed: 0 }, { ends: 2, maxWindSpeed: 9, distanceMin: 30, distanceMax: 40 }];
for (const config of cfgs) for (let seed = 1; seed <= 12; seed++) for (const end of [0, 1, 7]) {
  scenes.push({ config, seed: seed * 7919, end, expect: generateScene(resolveArcheryRules(config), seed * 7919, end) });
}

const shots: any[] = [];
for (let i = 0; i < 90; i++) {
  const config = cfgs[i % 3];
  const cfg = resolveArcheryRules(config);
  const scene = generateScene(cfg, 1000 + i, i % 9);
  const bow = BOWS[i % BOWS.length]!, arrow = ARROWS[(i >> 1) % ARROWS.length]!;
  const draw = i % 5 === 0 ? 0.6 : 1;
  const weak = i % 7 === 3, under = i % 7 === 5;
  const aim = suggestedAim(scene, bow.id, arrow.id, draw);
  const jitter = i % 4 === 0 ? 0 : (rnd() - 0.5) * 2;
  const input: ShotInput = {
    bowId: bow.id, arrowId: arrow.id, yawDeg: (aim ? aim.yawDeg : 0) + jitter, pitchDeg: (aim ? aim.pitchDeg : 3) + jitter * 0.7 - (under ? 0.9 : 0),
    draw: weak ? 0.45 : draw, holdMs: Math.floor(rnd() * 5000),
  };
  const shooter = (i % 2) as 0 | 1;
  const secretSeed = Math.floor(rnd() * 4294967296);
  shots.push({ config, scene, shooter, input, secretSeed, expect: simulateShot(cfg, scene, shooter, input, secretSeed) });
}
// rejected inputs
const baseScene = generateScene(resolveArcheryRules({}), 5, 0);
const goodIn: ShotInput = { bowId: 'recurve', arrowId: 'wood', yawDeg: 0, pitchDeg: 4, draw: 1, holdMs: 0 };
for (const [name, patch] of Object.entries({
  badBow: { bowId: 'x' }, badArrow: { arrowId: 'x' }, lowDraw: { draw: 0.1 }, highDraw: { draw: 1.5 }, yawBig: { yawDeg: 31 },
  pitchBig: { pitchDeg: 61 }, nan: { draw: NaN }, negHold: { holdMs: -1 },
})) {
  const input = { ...goodIn, ...(patch as object) } as ShotInput;
  shots.push({ name, config: {}, scene: baseScene, shooter: 0, input: JSON.parse(JSON.stringify(input, (_k, v) => (typeof v === 'number' && !isFinite(v) ? null : v))), secretSeed: 1,
    expect: simulateShot(resolveArcheryRules({}), baseScene, 0, input, 1) });
}

const sway: any[] = [];
for (let i = 0; i < 20; i++) {
  const scene = generateScene(resolveArcheryRules({}), 300 + i, 0);
  const bow = BOWS[i % 3]!; const draw = 0.4 + 0.03 * i; const holdMs = i * 413;
  sway.push({ seed: 300 + i, bowId: bow.id, draw, holdMs, shooter: i % 2, expect: swayAt(scene, (i % 2) as 0 | 1, findBow(bow.id)!, draw, holdMs) });
}

// whole matches: a scripted driver mixing perfect shots, sloppy shots, timeouts, junk actions and leaving
type Step = { op: string; player?: string; nowMs: number; input?: ShotInput; secretSeed?: number; kind?: string; expect: any };
const matches: any[] = [];
for (let m = 0; m < 12; m++) {
  const config = m % 3 === 0 ? { ends: 2 } : m % 3 === 1 ? { ends: 1, maxAutoShots: 2, shootOutMaxEnds: 2 } : { ends: 3, maxAutoShots: 1 };
  const seed = 5000 + m * 31;
  const created = createMatch(['p1', 'p2'], { seed, nowMs: 1000, config });
  if (!created.ok) throw new Error('create');
  let s: ArcheryState = created.state; let t = 1000;
  const steps: Step[] = [];
  const record = (st: Omit<Step, 'expect'>, r: any) => {
    steps.push({ ...st, expect: r.ok ? { ok: true, events: r.events, state: r.state } : r });
    if (r.ok) s = r.state;
  };
  for (let i = 0; i < 80 && s.phase !== 'resolved'; i++) {
    t += 500 + Math.floor(rnd() * 3000);
    const pid = s.players[s.turn];
    const roll = rnd();
    if (roll < 0.1) { record({ op: 'ready', player: 'nobody', nowMs: t }, applyReady(s, 'nobody', t)); continue; }
    if (roll < 0.15) { record({ op: 'ready', player: pid, nowMs: s.phaseSince }, applyReady(s, pid, s.phaseSince)); continue; }
    if (roll < 0.2 && m === 11 && i > 6) { record({ op: 'remove', player: pid, nowMs: t }, removePlayer(s, pid)); continue; }
    if (s.phase === 'awaiting_ready') {
      if (roll < 0.3) { t += s.config.readyTimeoutMs; record({ op: 'timeout', kind: 'ready', nowMs: t }, applyTimeout(s, 'ready', t)); }
      else { t = Math.max(t, s.phaseSince + s.config.minPauseMs); record({ op: 'ready', player: pid, nowMs: t }, applyReady(s, pid, t)); }
    } else {
      if (roll < 0.35) { t += s.config.shotClockMs; record({ op: 'timeout', kind: 'shot', nowMs: t }, applyTimeout(s, 'shot', t)); continue; }
      const bow = BOWS[Math.floor(rnd() * 3)]!, arrow = ARROWS[Math.floor(rnd() * 3)]!;
      const aim = suggestedAim(s.scene, bow.id, arrow.id, 1);
      const sloppy = rnd() < 0.5 ? 0 : (rnd() - 0.5) * 0.8;
      const input: ShotInput = { bowId: bow.id, arrowId: arrow.id, yawDeg: (aim ? aim.yawDeg : 0) + sloppy, pitchDeg: (aim ? aim.pitchDeg : 3) + sloppy, draw: 1, holdMs: Math.floor(rnd() * 4000) };
      const secretSeed = Math.floor(rnd() * 4294967296);
      record({ op: 'shot', player: pid, nowMs: t, input, secretSeed }, applyShot(s, pid, input, { nowMs: t, secretSeed }));
    }
  }
  matches.push({ name: `match-${m}`, players: ['p1', 'p2'], seed, nowMs: 1000, config, steps, final: s });
}

mkdirSync(new URL('../vectors/', import.meta.url), { recursive: true });
writeFileSync(new URL('../vectors/archery.json', import.meta.url), JSON.stringify({ game: 'archery', rulesVersion: RULES_VERSION, scenes, shots, sway, matches }));
console.log('vectors:', scenes.length, 'scenes,', shots.length, 'shots,', sway.length, 'sway,', matches.length, 'matches,', matches.reduce((n, m) => n + m.steps.length, 0), 'steps');
