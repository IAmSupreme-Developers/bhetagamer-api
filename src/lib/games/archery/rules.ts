import type { MatchConfig } from '../../gaas/types';

export const ARCHERY_MATCH_CONFIG: MatchConfig = {
  groupMinSize: 1,
  groupMaxSize: 1,
  groupWaitMs: 15_000,
  minGroups: 2,
  maxGroups: 2,
  lobbyWaitMs: 10_000,
};

export interface TargetRing {
  label: string;
  /** Normalised radius 0–1 (1 = outer edge of target board) */
  radiusNorm: number;
  points: number;
  color: string;
}

export interface ArcheryRules {
  minPlayers: number;
  maxPlayers: number;
  sets: number;
  arrowsPerSet: number;
  /** Distance from archer to target in metres (visual scale only) */
  targetDistance: number;
  /** 0 = no wind. Max random wind speed in m/s applied as arrow drift */
  maxWindSpeed: number;
  /** Whether wind direction changes each set */
  windChangesPerSet: boolean;
  /** Hand tremor amplitude 0–1 (0 = none) */
  tremorAmplitude: number;
  /** Rings from innermost (bullseye) to outermost */
  rings: TargetRing[];
  /** Miss = arrow lands outside all rings */
  missPenalty: number;
  /**
   * Minimum valid draw power (0-1) — a shot below this is rejected
   * server-side entirely, not just penalized. 0 = no floor.
   */
  minPower: number;
  /**
   * Maximum valid draw power (0-1) — a shot above this is clamped down
   * to this value server-side before scoring. 1 = no ceiling (full
   * draw allowed).
   */
  maxPower: number;
}

export const ARCHERY_RULES: ArcheryRules = {
  minPlayers: 2,
  maxPlayers: 8,
  sets: 2,
  arrowsPerSet: 3,
  targetDistance: 70,
  maxWindSpeed: 5,       // 0 disables wind entirely
  windChangesPerSet: true,
  tremorAmplitude: 0.04, // 0 disables tremor
  missPenalty: 0,
  minPower: 0.05,
  maxPower: 1,
  rings: [
    { label: 'X',      radiusNorm: 0.06, points: 10, color: '#FFD700' }, // inner gold
    { label: '10',     radiusNorm: 0.12, points: 10, color: '#FFD700' },
    { label: '9',      radiusNorm: 0.20, points:  9, color: '#FF4444' },
    { label: '8',      radiusNorm: 0.28, points:  8, color: '#FF4444' },
    { label: '7',      radiusNorm: 0.38, points:  7, color: '#4488FF' },
    { label: '6',      radiusNorm: 0.48, points:  6, color: '#4488FF' },
    { label: '5',      radiusNorm: 0.58, points:  5, color: '#111111' },
    { label: '4',      radiusNorm: 0.68, points:  4, color: '#111111' },
    { label: '3',      radiusNorm: 0.78, points:  3, color: '#FFFFFF' },
    { label: '2',      radiusNorm: 0.88, points:  2, color: '#FFFFFF' },
    { label: '1',      radiusNorm: 1.00, points:  1, color: '#FFFFFF' },
  ],
};

// ── Tenant-overridable game rules ───────────────────────────────────────
//
// A tenant can request custom archery rules at session-creation time
// (POST /api/v1/sessions' generic `gameRules` field — see that route;
// unlike matchConfig/afkConfig, this isn't a cross-game shape, so it
// lives entirely within archery's own files, not gaas/types.ts).
// Everything here is OPTIONAL — a tenant sending nothing gets
// ARCHERY_RULES completely unchanged, same "defaults live in one
// object, overrides are a Partial of it" shape as resolveMatchConfig/
// resolveAfkConfig. Explicitly NOT included: sets, arrowsPerSet,
// tremorAmplitude, minPlayers/maxPlayers, missPenalty — not part of
// what was actually requested as tenant-configurable; everything
// purely about rendering (trees, lighting, camera, colors beyond the
// rings themselves) was never part of this at all, since none of that
// is game data.
export interface ArcheryRulesOverride {
  targetDistance?:    number;
  minPower?:          number;
  maxPower?:          number;
  maxWindSpeed?:      number;
  windChangesPerSet?: boolean;
  rings?:             TargetRing[];
}

const NUMERIC_BOUNDS: Record<'targetDistance' | 'minPower' | 'maxPower' | 'maxWindSpeed', { min: number; max: number }> = {
  targetDistance: { min: 10, max: 200 },
  minPower:       { min: 0, max: 1 },
  maxPower:       { min: 0, max: 1 },
  maxWindSpeed:   { min: 0, max: 20 },
};

function clamp(value: number, bounds: { min: number; max: number }): number {
  return Math.min(bounds.max, Math.max(bounds.min, value));
}

/**
 * Ring array is structural, not numeric — validated rather than
 * clamped. A malformed or missing rings override falls back to the
 * platform default entirely (not partially patched), since a
 * mismatched/incomplete ring set would silently break scoring in ways
 * a numeric clamp can't meaningfully fix.
 */
function isValidRings(rings: unknown): rings is TargetRing[] {
  if (!Array.isArray(rings) || rings.length === 0) return false;
  return rings.every((r: any) =>
    r && typeof r.label === 'string' &&
    typeof r.radiusNorm === 'number' && r.radiusNorm > 0 && r.radiusNorm <= 1 &&
    typeof r.points === 'number' &&
    typeof r.color === 'string'
  );
}

/**
 * Resolves a platform default merged with tenant-requested overrides,
 * every numeric field clamped to NUMERIC_BOUNDS. Returns ARCHERY_RULES
 * unchanged (no clamping needed — it's already trusted) if no
 * overrides are given, so this is always safe to call even when a
 * tenant didn't customize anything — same shape as resolveMatchConfig/
 * resolveAfkConfig.
 */
export function resolveArcheryRules(overrides?: ArcheryRulesOverride): ArcheryRules {
  if (!overrides) return ARCHERY_RULES;

  const merged: ArcheryRules = {
    ...ARCHERY_RULES,
    targetDistance:    clamp(overrides.targetDistance    ?? ARCHERY_RULES.targetDistance,    NUMERIC_BOUNDS.targetDistance),
    minPower:          clamp(overrides.minPower          ?? ARCHERY_RULES.minPower,          NUMERIC_BOUNDS.minPower),
    maxPower:          clamp(overrides.maxPower          ?? ARCHERY_RULES.maxPower,          NUMERIC_BOUNDS.maxPower),
    maxWindSpeed:      clamp(overrides.maxWindSpeed      ?? ARCHERY_RULES.maxWindSpeed,      NUMERIC_BOUNDS.maxWindSpeed),
    windChangesPerSet: overrides.windChangesPerSet        ?? ARCHERY_RULES.windChangesPerSet,
    rings:             isValidRings(overrides.rings) ? overrides.rings : ARCHERY_RULES.rings,
  };

  // Cross-field sanity — a max below its own min is nonsensical (no
  // valid power value could ever satisfy both), not just out of range.
  if (merged.maxPower < merged.minPower) merged.maxPower = merged.minPower;

  return merged;
}