// Records the frozen vector file from the ORIGINAL engine (reference/), never from the package.
//   npx tsx scripts/record-vectors.ts          create vectors/ludo.json, or APPEND new entries to it
// Existing entries are never changed or removed (they are frozen, see vectors/FROZEN.md).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { LudoEngine } from '../reference/LudoEngine';
import { LUDO_RULES as REF, LUDO_RULES_CLASSIC as REF_CLASSIC, LUDO_RULES_FAST as REF_FAST } from '../reference/rules';
import type { LudoRules as RefRules } from '../reference/rules';
import { forceRoll, mulberry32 } from '../test/helpers/reference';
import { buildWire, handSpecs } from './vector-specs';
import type { Act, Color, RulesSel, Spec, Wire } from './vector-specs';

const json = <T>(v: T): T => JSON.parse(JSON.stringify(v));
/** Reverse of the legacy strings, written out here so the vectors do not depend on the package. */
const REASON: Record<string, string> = {
  'Game is over': 'game_over', 'Not your turn': 'not_your_turn', 'Already rolled': 'already_rolled',
  'Roll first': 'roll_first', 'Token cannot move': 'token_cannot_move',
};

export function refRulesFor(sel: RulesSel): RefRules {
  if (sel === 'default') return REF;
  if (sel === 'classic') return REF_CLASSIC;
  if (sel === 'fast') return REF_FAST;
  return { ...REF, safeSquares: REF.safeSquares.slice(), ...(sel as Partial<RefRules>) };
}

export interface Vector {
  name: string; tags: string[]; rules: RulesSel; colors: Color[]; playerIds: string[]; note?: string;
  state: Wire; action: Act;
  expect: { ok: true; state: Wire } | { ok: false; reason: string };
}
export interface Replay {
  name: string; tags: string[]; rules: RulesSel; colors: Color[]; playerIds: string[]; actions: Act[]; expect: { state: Wire };
}
export interface VectorFile { format: 1; vectors: Vector[]; replays: Replay[] }

function apply(e: LudoEngine, a: Act): Wire | string {
  if (a.kind === 'roll') { const r = forceRoll(e, a.playerId, a.dice); return typeof r === 'string' ? r : e.getState(); }
  if (a.kind === 'move') { const r = e.moveToken(a.playerId, a.tokenId); return typeof r === 'string' ? r : e.getState(); }
  e.removePlayer(a.playerId);
  return e.getState();
}
const expectOf = (after: Wire | string): Vector['expect'] => typeof after === 'string'
  ? { ok: false, reason: REASON[after] ?? (() => { throw new Error(`unmapped rejection text "${after}"`); })() }
  : { ok: true, state: json(after) };

export function buildHandVectors(): Vector[] {
  const out: Vector[] = [];
  for (const spec of handSpecs()) {
    const ids = spec.colors.map((_, i) => `p${i}`);
    const e = new LudoEngine(refRulesFor(spec.oracleRules ?? spec.rules), ids, spec.colors);
    e.loadState(buildWire(spec.colors, spec.setup));
    spec.steps.forEach((step, i) => {
      const before = json(e.getState());
      const after = apply(e, step.act);
      try { step.guard(before, after); } catch (err) { throw new Error(`spec "${spec.name}" step ${i + 1}: ${(err as Error).message}`); }
      const v: Vector = {
        name: spec.steps.length > 1 ? `${spec.name} [${i + 1}/${spec.steps.length}]` : spec.name,
        tags: spec.tags, rules: spec.rules, colors: spec.colors, playerIds: ids, state: before, action: step.act, expect: expectOf(after),
      };
      if (spec.note) v.note = spec.note;
      out.push(v);
    });
  }
  return out;
}

const SEEDED: Array<{ rules: RulesSel; n: number; seed: number; label: string }> = [
  { rules: 'default', n: 2, seed: 5101, label: 'default 2p' }, { rules: 'default', n: 3, seed: 5102, label: 'default 3p' },
  { rules: 'default', n: 4, seed: 5103, label: 'default 4p' }, { rules: 'classic', n: 2, seed: 5104, label: 'classic 2p' },
  { rules: 'classic', n: 4, seed: 5105, label: 'classic 4p' }, { rules: 'fast', n: 2, seed: 5106, label: 'fast 2p' },
  { rules: 'fast', n: 3, seed: 5107, label: 'fast 3p' },
  { rules: { sixGrantsExtraRoll: true, captureGrantsExtraRoll: true, finishGrantsExtraRoll: true, stackBlocksPath: true }, n: 3, seed: 5108, label: 'all extra rolls + block 3p' },
];
const COLORS: Color[] = ['red', 'blue', 'yellow', 'green'];

/** Plays a seeded game on the oracle, calling `on` for every attempted action (accepted or rejected). */
function playOracle(rules: RulesSel, n: number, seed: number, on: (before: Wire, a: Act, after: Wire | string) => void): LudoEngine {
  const rng = mulberry32(seed);
  const ids = COLORS.slice(0, n).map((_, i) => `p${i}`);
  const e = new LudoEngine(refRulesFor(rules), ids, COLORS.slice(0, n));
  for (let step = 0; step < 20000 && !e.getState().gameOver; step++) {
    const st = e.getState();
    const cur = st.players[st.currentTurn];
    const r = rng();
    let act: Act;
    if (r < 0.01 && st.players.length >= 3 && !st.rolled && !st.players.some((p: Wire) => p.rank !== undefined)) {
      act = { kind: 'remove', playerId: st.players[Math.floor(rng() * st.players.length)].id }; // never a ranked player (Q10)
    } else if (r < 0.12) {
      const pid = rng() < 0.5 ? cur.id : st.players[Math.floor(rng() * st.players.length)].id;
      act = rng() < 0.5 ? { kind: 'roll', playerId: pid, dice: Math.floor(rng() * 6) + 1 }
        : { kind: 'move', playerId: pid, tokenId: cur.tokens[Math.floor(rng() * cur.tokens.length)].id };
    } else if (!st.rolled) {
      act = { kind: 'roll', playerId: cur.id, dice: rng() < 0.3 ? 6 : Math.floor(rng() * 6) + 1 };
    } else {
      const m = st.movableTokens as string[];
      act = { kind: 'move', playerId: cur.id, tokenId: m[Math.floor(rng() * m.length)] };
    }
    const before = json(st);
    const after = apply(e, act);
    on(before, act, after);
  }
  return e;
}

/** About 1 accepted transition in 50 per game, plus the first rejection of each reason. */
export function buildSeededVectors(): Vector[] {
  const out: Vector[] = [];
  for (const g of SEEDED) {
    const ids = COLORS.slice(0, g.n).map((_, i) => `p${i}`);
    const pick = mulberry32(g.seed * 7 + 1);
    const seenReason: Record<string, boolean> = {};
    let k = 0;
    playOracle(g.rules, g.n, g.seed, (before, act, after) => {
      let record = false;
      if (typeof after === 'string') { if (!seenReason[after]) { seenReason[after] = true; record = true; } }
      else record = pick() < 1 / 50;
      if (!record) return;
      k++;
      out.push({ name: `seeded ${g.label} #${g.seed}-${k}`, tags: ['seeded'], rules: g.rules, colors: COLORS.slice(0, g.n), playerIds: ids, state: before, action: act, expect: expectOf(after) });
    });
  }
  return out;
}

/** Whole games: the accepted actions in order, and the final wire state. */
export function buildReplays(): Replay[] {
  const picks: Array<{ rules: RulesSel; n: number; seed: number; label: string }> = [
    { rules: 'fast', n: 2, seed: 6101, label: 'fast 2p' }, { rules: 'default', n: 2, seed: 6102, label: 'default 2p' },
    { rules: 'classic', n: 3, seed: 6103, label: 'classic 3p' }, { rules: 'default', n: 4, seed: 6104, label: 'default 4p with removals possible' },
  ];
  return picks.map(p => {
    const actions: Act[] = [];
    const e = playOracle(p.rules, p.n, p.seed, (_b, act, after) => { if (typeof after !== 'string') actions.push(act); });
    return {
      name: `replay ${p.label} #${p.seed}`, tags: ['replay'], rules: p.rules, colors: COLORS.slice(0, p.n),
      playerIds: COLORS.slice(0, p.n).map((_, i) => `p${i}`), actions, expect: { state: json(e.getState()) },
    };
  });
}

const line = (v: unknown) => '    ' + JSON.stringify(v);
export function serialize(f: VectorFile): string {
  return `{\n  "format": 1,\n  "vectors": [\n${f.vectors.map(line).join(',\n')}\n  ],\n  "replays": [\n${f.replays.map(line).join(',\n')}\n  ]\n}\n`;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const target = new URL('../vectors/ludo.json', import.meta.url);
  const existing: VectorFile = existsSync(target) ? JSON.parse(readFileSync(target, 'utf8')) : { format: 1, vectors: [], replays: [] };
  const haveV: Record<string, boolean> = {};
  const haveR: Record<string, boolean> = {};
  existing.vectors.forEach(v => { haveV[v.name] = true; });
  existing.replays.forEach(r => { haveR[r.name] = true; });
  const newV = [...buildHandVectors(), ...buildSeededVectors()].filter(v => !haveV[v.name]);
  const newR = buildReplays().filter(r => !haveR[r.name]);
  const next: VectorFile = { format: 1, vectors: existing.vectors.concat(newV), replays: existing.replays.concat(newR) };
  const text = serialize(next);
  writeFileSync(target, text);
  console.log(`vectors/ludo.json: ${existing.vectors.length} + ${newV.length} vectors, ${existing.replays.length} + ${newR.length} replays, ${text.length} bytes`);
  console.log(`sha256 ${createHash('sha256').update(text).digest('hex')}`);
}
