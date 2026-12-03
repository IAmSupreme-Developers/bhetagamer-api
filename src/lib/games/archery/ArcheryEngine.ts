import { ArcheryRules } from './rules';
import { resolveWinnersByScore } from '../../game-engine-multi/teams';

export interface Vec2 { x: number; y: number; }

export interface ArrowShot {
  /** Normalised hit position on target face (-1 to 1 on each axis) */
  hitNorm: Vec2;
  points: number;
  ringLabel: string;
  miss: boolean;
}

export interface PlayerSetScore {
  playerId: string;
  shots: ArrowShot[];
  setTotal: number;
}

export interface ArcheryGameState {
  players: string[];           // player IDs in turn order
  currentPlayerIndex: number;
  currentSet: number;          // 1-based
  arrowsFiredThisSet: number;
  /** wind vector for current set, magnitude in m/s */
  wind: Vec2;
  scores: Record<string, PlayerSetScore[]>; // playerId → per-set scores
  gameOver: boolean;
  winners: string[];           // sorted by total score desc
}

export class ArcheryEngine {
  private rules: ArcheryRules;
  private state: ArcheryGameState;
  private groups: string[][];

  constructor(rules: ArcheryRules, playerIds: string[], groups: string[][] = []) {
    this.rules = rules;
    this.groups = groups.length > 0 ? groups : playerIds.map(id => [id]);
    this.state = {
      players: [...playerIds],
      currentPlayerIndex: 0,
      currentSet: 1,
      arrowsFiredThisSet: 0,
      wind: this.generateWind(),
      scores: Object.fromEntries(playerIds.map(id => [id, []])),
      gameOver: false,
      winners: [],
    };
    playerIds.forEach(id => this.state.scores[id].push({ playerId: id, shots: [], setTotal: 0 }));
  }

  private generateWind(): Vec2 {
    const max = this.rules.maxWindSpeed;
    if (max === 0) return { x: 0, y: 0 };
    const angle = Math.random() * Math.PI * 2;
    const speed = Math.random() * max;
    return { x: Math.cos(angle) * speed, y: Math.sin(angle) * speed };
  }

  getState(): ArcheryGameState {
    return JSON.parse(JSON.stringify(this.state));
  }

  /**
   * Restore a previously-captured state — mirrors ChkobeEngine/LudoEngine's
   * loadState(). Added for the rehydrate-revive path in
   * archery/socket-handlers.ts (a room's engine loses its prototype after
   * a JSON round-trip through Redis; this rebuilds it). rules/groups are
   * separate constructor args, not part of state — pass those to `new
   * ArcheryEngine(...)` as usual, then call this for the mutable state.
   */
  loadState(state: ArcheryGameState): void {
    this.state = state;
  }

  /**
   * Record a shot for the current player.
   * @param aimNorm  Normalised aim point (-1..1 on each axis) — raw from client before server-side physics
   * @param power    0–1 pull power
   * @returns ArrowShot or error string
   */
  shoot(playerId: string, aimNorm: Vec2, power: number): ArrowShot | string {
    if (this.state.gameOver) return 'Game is over';
    const currentId = this.state.players[this.state.currentPlayerIndex];
    if (playerId !== currentId) return 'Not your turn';

    // Apply wind drift (scaled by distance and inverse power — harder pull = less drift)
    const windScale = (this.rules.targetDistance / 70) * (1 - power * 0.4) * 0.012;
    const hit: Vec2 = {
      x: aimNorm.x + this.state.wind.x * windScale,
      y: aimNorm.y + this.state.wind.y * windScale,
    };

    // Clamp to [-1.5, 1.5] — beyond 1.0 norm radius = miss
    hit.x = Math.max(-1.5, Math.min(1.5, hit.x));
    hit.y = Math.max(-1.5, Math.min(1.5, hit.y));

    const dist = Math.sqrt(hit.x * hit.x + hit.y * hit.y);
    const miss = dist > 1.0;

    let points = this.rules.missPenalty;
    let ringLabel = 'M';

    if (!miss) {
      const ring = this.rules.rings.find(r => dist <= r.radiusNorm);
      if (ring) { points = ring.points; ringLabel = ring.label; }
    }

    const shot: ArrowShot = { hitNorm: hit, points, ringLabel, miss };

    const setIdx = this.state.currentSet - 1;
    const playerSet = this.state.scores[playerId][setIdx];
    playerSet.shots.push(shot);
    playerSet.setTotal += points;

    this.state.arrowsFiredThisSet++;

    // Advance turn
    this.advanceTurn();

    return shot;
  }

  private advanceTurn(): void {
    const { players, arrowsPerSet, sets } = { ...this.rules, players: this.state.players };
    const totalArrowsThisSet = arrowsPerSet * players.length;

    if (this.state.arrowsFiredThisSet >= totalArrowsThisSet) {
      // Set complete
      if (this.state.currentSet >= sets) {
        this.state.gameOver = true;
        this.state.winners = this.computeWinners();
        return;
      }
      // Next set
      this.state.currentSet++;
      this.state.arrowsFiredThisSet = 0;
      this.state.currentPlayerIndex = 0;
      if (this.rules.windChangesPerSet) this.state.wind = this.generateWind();
      players.forEach(id => this.state.scores[id].push({ playerId: id, shots: [], setTotal: 0 }));
    } else {
      this.state.currentPlayerIndex = (this.state.currentPlayerIndex + 1) % players.length;
    }
  }

  private computeWinners(): string[] {
    const totals = this.getTotals();
    return resolveWinnersByScore(this.groups, id => totals[id] ?? 0);
  }

  getTotals(): Record<string, number> {
    return Object.fromEntries(
      this.state.players.map(id => [
        id,
        this.state.scores[id].reduce((s, set) => s + set.setTotal, 0),
      ])
    );
  }
}
