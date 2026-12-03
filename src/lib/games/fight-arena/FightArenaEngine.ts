/**
 * fight-arena — team update. Real GroupMatchmaker integration
 * (socket-handlers.ts) means groups can now have more than one player
 * per side — this required two real fixes here, not just new config:
 *
 * 1. checkGameOver() previously checked "only 1 PLAYER alive total,"
 *    which is only correct for strict 1-per-side matches. A 2v2 where
 *    one team has 2 survivors and the other has 0 would never have
 *    ended under that check (alive.length === 2 fails "<= 1"). Rewritten
 *    to group by team and check which TEAMS still have any living
 *    member, not how many individual players are alive.
 * 2. The hit-resolution loop in processInput() had no concept of team
 *    at all — every other player was a valid target regardless of side.
 *    Now gated by a `friendlyFire` flag (from FightArenaConfig, so it's
 *    set per-match, not hardcoded): teammates are skipped as targets
 *    unless friendly fire is explicitly on.
 *
 * Everything else (animation timing, hitbox/hurtbox constants, hit-stop)
 * is unchanged from the Stick Fighter port — see git history / earlier
 * COMPLETED.md entries for that reasoning, not repeated here.
 */

import type { GameEngine, GameOverResult, EventBusLike } from '../shared/engine/game-engine';

type Action = 'idle' | 'attack' | 'hurt';

interface FighterState {
  id: string;
  team: number; // index into the groups array this engine was initialized with
  x: number;
  y: number;
  vx: number;
  vy: number;
  facing: 'left' | 'right';
  health: number;
  action: Action;
  actionElapsedMs: number;
  idleAnimMs: number;
  hitstopMs: number;
}

export interface FightArenaState {
  players: FighterState[];
}

/** Intent, not outcome — docs/5/03. */
export interface FightArenaInput {
  moveX: number;
  moveY: number;
  firing: boolean;
}

export interface FightArenaConfig {
  bounds: { width: number; height: number };
  /** Off by default — teammates can't be hit unless explicitly enabled. */
  friendlyFire: boolean;
}

const MAX_SPEED_X = 180;
const MAX_SPEED_Y = 120;

const ATTACK_FRAME_MS = 50;
const ATTACK_FRAMES = 6;
const ATTACK_HIT_AT_MS = 3 * ATTACK_FRAME_MS;
const ATTACK_DURATION_MS = ATTACK_FRAMES * ATTACK_FRAME_MS;

const HURT_FRAME_MS = 50;
const HURT_FRAMES = 5;
const HURT_DURATION_MS = HURT_FRAMES * HURT_FRAME_MS;

const STAND_FRAME_MS = 67;
const STAND_FRAMES = 3;
const RUN_FRAME_MS = 50;
const RUN_FRAMES = 4;

const HITSTOP_MS = 83;
const DAMAGE = 20;

interface Box { x: number; y: number; w: number; h: number; }

function getPunchHitbox(p: FighterState): Box {
  const offX = p.facing === 'right' ? 0 : -56;
  return { x: p.x + offX, y: p.y - 12, w: 56, h: 24 };
}

function getHurtbox(p: FighterState): Box {
  return { x: p.x - 22, y: p.y - 6, w: 44, h: 12 };
}

function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export class FightArenaEngine implements GameEngine<FightArenaState, FightArenaInput, FightArenaConfig> {
  readonly pacing = 'realtime' as const;
  private bounds: FightArenaConfig['bounds'] = { width: 800, height: 450 };
  private friendlyFire = false;

  /**
   * Spawns N teams of M players each, spread across the arena width
   * (team 0 at the left margin, the last team at the right margin,
   * evenly spaced in between for >2 teams — though matchmaking's
   * current config keeps maxGroups at 2, see game-configs.ts). Within a
   * team, members spread vertically around the arena's vertical center.
   * Facing is set toward the arena's horizontal center, so a team
   * spawned on the left faces right and vice versa — teams don't spawn
   * facing away from the fight.
   */
  initialize(groups: string[][], config: FightArenaConfig): FightArenaState {
    this.bounds = config.bounds;
    this.friendlyFire = config.friendlyFire;

    const margin = 80;
    const numTeams = groups.length;
    const players: FighterState[] = [];

    groups.forEach((teamPlayerIds, teamIndex) => {
      const teamX = numTeams > 1
        ? margin + teamIndex * (this.bounds.width - margin * 2) / (numTeams - 1)
        : this.bounds.width / 2;
      const facing: 'left' | 'right' = teamX < this.bounds.width / 2 ? 'right' : 'left';
      const memberSpacing = 40;

      teamPlayerIds.forEach((id, memberIndex) => {
        const yOffset = (memberIndex - (teamPlayerIds.length - 1) / 2) * memberSpacing;
        players.push({
          id, team: teamIndex,
          x: teamX,
          y: Math.max(0, Math.min(this.bounds.height, this.bounds.height / 2 + yOffset)),
          vx: 0, vy: 0,
          facing,
          health: 100,
          action: 'idle',
          actionElapsedMs: 0,
          idleAnimMs: 0,
          hitstopMs: 0,
        });
      });
    });

    return { players };
  }

  validateInput(_state: FightArenaState, _playerId: string, input: FightArenaInput): boolean {
    return Math.hypot(input.moveX, input.moveY) <= 1;
  }

  processInput(state: FightArenaState, playerId: string, input: FightArenaInput, bus: EventBusLike): FightArenaState {
    const p = state.players.find(x => x.id === playerId);
    if (!p || p.health <= 0 || p.action !== 'idle') return state;

    p.vx = input.moveX * MAX_SPEED_X;
    p.vy = input.moveY * MAX_SPEED_Y;
    if (input.moveX > 0.1) p.facing = 'right';
    else if (input.moveX < -0.1) p.facing = 'left';

    if (input.firing) {
      p.action = 'attack';
      p.actionElapsedMs = 0;
      p.vx = 0;
      p.vy = 0;
    }

    return state;
  }

  tick(state: FightArenaState, deltaMs: number, bus: EventBusLike): FightArenaState {
    for (const p of state.players) {
      // A player can die mid-attack-windup from an earlier player's hit
      // this same tick (state.players is processed in array order, not
      // simultaneously) — without this guard, their own already-in-
      // progress attack would still resolve on a LATER tick and could
      // land a hit on someone else after they're already dead. Real bug,
      // found while investigating the "both sides saw 'you lost'" report
      // — not confirmed as THE cause yet (see the diagnostic logging
      // added alongside this), but a genuine bug regardless of whether
      // it's the specific cause.
      if (p.health <= 0) continue;

      if (p.hitstopMs > 0) {
        p.hitstopMs = Math.max(0, p.hitstopMs - deltaMs);
        continue;
      }

      if (p.action === 'attack') {
        const before = p.actionElapsedMs;
        p.actionElapsedMs += deltaMs;

        if (before < ATTACK_HIT_AT_MS && p.actionElapsedMs >= ATTACK_HIT_AT_MS) {
          const hitbox = getPunchHitbox(p);
          for (const other of state.players) {
            if (other.id === p.id || other.health <= 0) continue;
            // Friendly-fire gate — the one new check in this loop.
            // Everything else here (hit-stop, damage, event emit) is
            // unchanged from the pre-team version.
            if (!this.friendlyFire && other.team === p.team) continue;
            if (overlaps(hitbox, getHurtbox(other))) {
              other.health = Math.max(0, other.health - DAMAGE);
              other.action = 'hurt';
              other.actionElapsedMs = 0;
              other.vx = 0;
              other.vy = 0;
              p.hitstopMs = HITSTOP_MS;
              other.hitstopMs = HITSTOP_MS;
              bus.emit({ type: 'player:hit', byId: p.id, targetId: other.id, damage: DAMAGE, targetHealthAfter: other.health });
            }
          }
        }

        if (p.actionElapsedMs >= ATTACK_DURATION_MS) {
          p.action = 'idle';
          p.actionElapsedMs = 0;
        }
      } else if (p.action === 'hurt') {
        p.actionElapsedMs += deltaMs;
        if (p.actionElapsedMs >= HURT_DURATION_MS) {
          p.action = 'idle';
          p.actionElapsedMs = 0;
        }
      }

      p.idleAnimMs += deltaMs;

      const dt = deltaMs / 1000;
      p.x = Math.max(0, Math.min(this.bounds.width,  p.x + p.vx * dt));
      p.y = Math.max(0, Math.min(this.bounds.height, p.y + p.vy * dt));
    }
    return state;
  }

  serialize(state: FightArenaState) {
    return {
      players: state.players.map(p => {
        let spriteState: 'stand' | 'run' | 'punch' | 'hurt';
        let frame: number;

        if (p.action === 'attack') {
          spriteState = 'punch';
          frame = Math.min(ATTACK_FRAMES - 1, Math.floor(p.actionElapsedMs / ATTACK_FRAME_MS));
        } else if (p.action === 'hurt') {
          spriteState = 'hurt';
          frame = Math.min(HURT_FRAMES - 1, Math.floor(p.actionElapsedMs / HURT_FRAME_MS));
        } else {
          const moving = Math.abs(p.vx) > 1 || Math.abs(p.vy) > 1;
          if (moving) {
            spriteState = 'run';
            frame = Math.floor(p.idleAnimMs / RUN_FRAME_MS) % RUN_FRAMES;
          } else {
            spriteState = 'stand';
            frame = Math.floor(p.idleAnimMs / STAND_FRAME_MS) % STAND_FRAMES;
          }
        }

        return {
          id: p.id, team: p.team, x: Math.round(p.x), y: Math.round(p.y),
          facing: p.facing, health: p.health,
          spriteState, frame,
        };
      }),
    };
  }

  /**
   * Team-aware — the real fix, not just new config. Groups the current
   * roster by `team`, finds which teams still have at least one living
   * member. Exactly one such team left → that WHOLE team wins (every
   * member's id, not just the survivors — a team win, matching the
   * "first team to have all members win" shape from the conversation
   * that asked for this). Zero teams left simultaneously → a draw.
   */
  checkGameOver(state: FightArenaState): GameOverResult | null {
    const totalTeams = new Set(state.players.map(p => p.team)).size;
    if (totalTeams <= 1) return null; // solo test room, nothing to decide

    const teamsWithSurvivors = new Set(
      state.players.filter(p => p.health > 0).map(p => p.team)
    );

    if (teamsWithSurvivors.size <= 1) {
      const winningTeam = teamsWithSurvivors.size === 1 ? [...teamsWithSurvivors][0] : undefined;
      const winner = winningTeam !== undefined
        ? state.players.filter(p => p.team === winningTeam).map(p => p.id)
        : null;
      // Temporary diagnostic logging — remove once the "both sides see
      // 'you lost'" report is confirmed fixed. Dumps the FULL roster
      // (every player's id/team/health) at the exact moment a winner is
      // decided, so a wrong team assignment or a stale/ghost player is
      // visible directly in server logs instead of guessed at from a
      // screenshot.
      console.log(
        `[fight-arena] checkGameOver roster:`,
        state.players.map(p => ({ id: p.id, team: p.team, health: p.health }))
      );
      console.log(`[fight-arena] checkGameOver winningTeam=${winningTeam ?? 'none (draw)'} winnerIds=${JSON.stringify(winner)}`);
      return { winner, reason: winningTeam !== undefined ? 'last team standing' : 'draw' };
    }
    return null;
  }
}