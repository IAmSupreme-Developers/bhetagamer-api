/**
 * docs/5/05-pilot-plan.md Milestones 1, 2, 3.
 *   1. objects moving on their own — done
 *   2. real player-driven movement — done
 *   3. shooting + server-authoritative hit resolution — this update
 *
 * Milestone 3 simplification, stated plainly: hit detection here is
 * proximity-based (nearest other player within HIT_RADIUS of the
 * shooter's own server-tracked position), not aim/raycast-based. A real
 * shipped game would need real aiming; this pilot only needs to prove
 * the actual non-negotiable rule from docs/5/03 — the server computes
 * the hit from ITS OWN tracked positions, never from a client's claim —
 * and proximity-based detection proves that just as well with much less
 * code. Aiming is content/polish, not the architectural point.
 */

import type { GameEngine, GameOverResult, EventBusLike } from '../shared/engine/game-engine';

interface DummyPlayerState {
  id: string;
  x: number;
  y: number;
  vx: number; // units/sec
  vy: number;
  health: number;
  cooldownMs: number; // time remaining before this player can fire again
}

export interface DummyState {
  players: DummyPlayerState[];
}

/**
 * Intent, not outcome — docs/5/03. moveX/moveY: normalized direction
 * (-1..1 each axis). firing: "I want to fire right now," not "I hit
 * someone" — the server decides that, in processInput below, never the
 * client.
 */
export interface DummyInput {
  moveX: number;
  moveY: number;
  firing: boolean;
}

export interface DummyConfig {
  bounds: { width: number; height: number };
}

const MAX_SPEED = 150;       // units/sec
const HIT_RADIUS = 30;       // units
const DAMAGE = 20;
const FIRE_COOLDOWN_MS = 500;

export class DummyRealtimeEngine implements GameEngine<DummyState, DummyInput, DummyConfig> {
  readonly pacing = 'realtime' as const;
  private bounds: DummyConfig['bounds'] = { width: 400, height: 400 };

  initialize(groups: string[][], config: DummyConfig): DummyState {
    this.bounds = config.bounds;
    const playerIds = groups.flat();
    return {
      players: playerIds.map((id, i) => ({
        id,
        x: 50 + i * 40,
        y: 50 + i * 40,
        vx: 0,
        vy: 0,
        health: 100,
        cooldownMs: 0,
      })),
    };
  }

  validateInput(_state: DummyState, _playerId: string, input: DummyInput): boolean {
    return Math.hypot(input.moveX, input.moveY) <= 1;
  }

  /**
   * Sets velocity from intent (unchanged from Milestone 2) and, new this
   * milestone, resolves a fire attempt using the server's OWN tracked
   * positions at this exact moment — never anything the client reports.
   * Cooldown is reset on any fire ATTEMPT (hit or miss), not only on a
   * successful hit — otherwise a client could hold fire and land a hit
   * every single tick (20/sec) instead of the intended rate limit.
   */
  processInput(state: DummyState, playerId: string, input: DummyInput, bus: EventBusLike): DummyState {
    const player = state.players.find(p => p.id === playerId);
    if (!player || player.health <= 0) return state;

    player.vx = input.moveX * MAX_SPEED;
    player.vy = input.moveY * MAX_SPEED;

    if (input.firing && player.cooldownMs <= 0) {
      player.cooldownMs = FIRE_COOLDOWN_MS;

      let nearest: DummyPlayerState | null = null;
      let nearestDist = Infinity;
      for (const other of state.players) {
        if (other.id === playerId || other.health <= 0) continue;
        const dist = Math.hypot(other.x - player.x, other.y - player.y);
        if (dist <= HIT_RADIUS && dist < nearestDist) { nearest = other; nearestDist = dist; }
      }

      // Temporary diagnostic logging — remove once shooting is confirmed
      // working. "no console output when pressing Space" was reported —
      // this was actually expected before now (there was no logging
      // here at all), not evidence of a bug either way.
      console.log(`[pilot-realtime] fire attempt by=${playerId} otherPlayers=${state.players.length - 1} nearest=${nearest?.id ?? 'none'} dist=${nearestDist === Infinity ? 'n/a' : nearestDist.toFixed(1)}`);

      if (nearest) {
        nearest.health = Math.max(0, nearest.health - DAMAGE);
        bus.emit({ type: 'player:hit', byId: playerId, targetId: nearest.id, damage: DAMAGE, targetHealthAfter: nearest.health });
        console.log(`[pilot-realtime] HIT: ${nearest.id} health now ${nearest.health}`);
      }
    }

    return state;
  }

  tick(state: DummyState, deltaMs: number): DummyState {
    const dt = deltaMs / 1000;
    for (const p of state.players) {
      if (p.cooldownMs > 0) p.cooldownMs = Math.max(0, p.cooldownMs - deltaMs);
      p.x = Math.max(0, Math.min(this.bounds.width,  p.x + p.vx * dt));
      p.y = Math.max(0, Math.min(this.bounds.height, p.y + p.vy * dt));
    }
    return state;
  }

  serialize(state: DummyState) {
    return {
      players: state.players.map(p => ({
        id: p.id, x: Math.round(p.x), y: Math.round(p.y), health: p.health,
      })),
    };
  }

  /**
   * Last-standing wins. Only meaningful now that rooms actually hold 2
   * players (see socket-handlers.ts's Milestone 3 update) — with a
   * single player this never fires, since alive.length would stay 1.
   */
  checkGameOver(state: DummyState): GameOverResult | null {
    const alive = state.players.filter(p => p.health > 0);
    if (state.players.length > 1 && alive.length <= 1) {
      return { winner: alive[0]?.id ?? null, reason: alive.length === 1 ? 'last standing' : 'draw' };
    }
    return null;
  }
}