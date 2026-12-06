export type RejectReason =
  | 'game_over' | 'not_your_turn' | 'wrong_phase' | 'too_early'
  | 'bad_input' | 'bad_equipment' | 'draw_too_low';

export type Phase = 'awaiting_ready' | 'aiming' | 'resolved';
export type Outcome = 'hit' | 'short' | 'over' | 'low' | 'wide';

export interface ArcheryConfig {
  ends: number;            // regulation ends; each end = one arrow per player
  minPauseMs: number;      // earliest `ready` after the previous shot
  readyTimeoutMs: number;  // max wait for `ready` before the server auto-readies
  shotClockMs: number;     // max time to shoot once aiming
  maxAutoShots: number;    // consecutive auto-shots before a forfeit
  autoShotDraw: number;    // draw used for an auto-shot (a dud)
  shootOutMaxEnds: number; // safety stop for tied matches
  escalation: number;      // extra wind per shoot-out end (fraction of base)
  distanceMin: number; distanceMax: number;           // metres
  targetHeightMin: number; targetHeightMax: number;   // metres
  targetOffsetMax: number; // sideways target offset, metres
  maxWindSpeed: number;    // m/s
  residualMaxDeg: number;  // secret per-shot aim error, degrees
  minDraw: number;         // shots below this are rejected
  maxHoldMs: number;       // longest counted hold
}

export interface Pickup { id: string; x: number; y: number } // x,y in 0..1 on the pickup area

export interface Scene {
  end: number;            // 0-based end index
  seed: number;
  difficulty: number;     // 0 in regulation, grows in the shoot-out
  distance: number;       // m, shooter to target plane
  targetX: number;        // m, sideways offset of target centre (+ = right)
  targetHeight: number;   // m, target centre above ground
  windSpeed: number;      // m/s
  windDirDeg: number;     // direction the wind blows TOWARD: 0 = toward target, 90 = to the right
  wind: { x: number; z: number }; // same wind as vector, m/s
  swaySeeds: [number, number];    // public: sway pattern of each player
  bowPickups: Pickup[];
  arrowPickups: Pickup[];
}

export interface ShotInput {
  bowId: string;
  arrowId: string;
  yawDeg: number;   // + = right
  pitchDeg: number; // + = up
  draw: number;     // 0..1 string pull
  holdMs: number;   // time held at full draw before release
}

export interface ShotResult {
  outcome: Outcome;
  ring: string | null;      // 'X','10'..'1' when hit
  points: number;
  normDist: number | null;  // distance from centre / target radius, at the target plane
  offsetX: number | null;   // m from centre at the plane (+ right)
  offsetY: number | null;   // m from centre at the plane (+ up)
  impact: { x: number; y: number; z: number };
  flightMs: number;
  speed: number;            // launch speed m/s
  launchYawDeg: number;     // aim + sway + residual
  launchPitchDeg: number;
  swayYawDeg: number; swayPitchDeg: number;
  residualYawDeg: number; residualPitchDeg: number;
  path: number[][];         // [tSeconds, x, y, z], about every 50 ms
}

export interface ShotRecord {
  end: number;
  player: string;
  auto: boolean;
  input: ShotInput;
  secretSeed: number;
  result: ShotResult;
}

export interface ArcheryState {
  v: 1;
  config: ArcheryConfig;
  players: [string, string];
  seed: number;
  end: number;
  turn: 0 | 1;
  phase: Phase;
  phaseSince: number;
  scene: Scene;
  shotsInEnd: number;
  endPoints: [number, number];
  scores: [number, number];
  endHistory: Array<[number, number]>;
  autoShots: [number, number];
  history: ShotRecord[];
  winner: string | null;
  endReason: 'score' | 'forfeit' | 'safety' | null;
}

export type ArcheryEvent =
  | { type: 'end_started'; end: number; first: string; scene: Scene }
  | { type: 'ready'; player: string; auto: boolean }
  | { type: 'shot_resolved'; player: string; auto: boolean; secretSeed: number; input: ShotInput; result: ShotResult; scores: [number, number] }
  | { type: 'autoshot'; player: string; count: number; max: number }
  | { type: 'end_over'; end: number; endPoints: [number, number]; scores: [number, number] }
  | { type: 'forfeit'; player: string; winner: string; why: 'autoshots' | 'left' }
  | { type: 'match_over'; winner: string | null; scores: [number, number]; reason: 'score' | 'forfeit' | 'safety' };

export type MatchResult =
  | { ok: true; state: ArcheryState; events: ArcheryEvent[] }
  | { ok: false; reason: RejectReason };

export interface ArcheryStatus {
  phase: Phase;
  over: boolean;
  winner: string | null;
  draw: boolean;
  end: number;
  turn: string | null;
  scores: [number, number];
  readyAvailableAt: number | null;
  readyDeadline: number | null;
  shotDeadline: number | null;
}
