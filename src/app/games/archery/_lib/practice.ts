/**
 * Practice: the same match as online, played locally against a bot with @beta-gamer/archery. No server, no socket.
 * Useful for trying the range, the controls and the animation. Timers (ready timeout, shot clock, auto-shots) run
 * here the way the server runs them online, so what you see is what a live match does.
 */
import {
  applyReady, applyShot, applyTimeout, createMatch, status, suggestedAim, BOWS, ARROWS,
} from '@beta-gamer/archery';
import type { ArcheryState, MatchResult, ShotInput } from '@beta-gamer/archery';
import { Action, ClientState, initialClientState, reduce } from './machine';
import type { Controller } from './controller';

const ME = 'you';
const BOT = 'bot';

export interface PracticeOptions {
  /** Overrides for the match rules (same shape a tenant's gameRules take). Shorter clocks make testing quicker. */
  config?: unknown;
  seed?: number;
}

export class PracticeSession implements Controller {
  private state: ClientState;
  private match: ArcheryState;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private botTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(private opts: PracticeOptions = {}) {
    const seed = opts.seed ?? Math.floor(Math.random() * 4294967296);
    const r = createMatch([ME, BOT], { seed, nowMs: Date.now(), config: { ends: 3, ...(opts.config as object | undefined) } });
    if (!r.ok) throw new Error('practice: cannot start');
    this.match = r.state;
    this.state = reduce(reduce(initialClientState({ playerId: ME, role: 'player' }), { type: 'connected' }), {
      type: 'started',
      payload: { roomId: 'practice', players: [{ id: ME, username: 'You' }, { id: BOT, username: 'Archer Bot' }], state: r.state, events: r.events },
    });
    this.arm();
  }

  getState = (): ClientState => this.state;
  subscribe = (l: () => void): (() => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };
  stop(): void { this.stopped = true; this.clear(); }

  private dispatch(a: Action): void {
    const next = reduce(this.state, a);
    if (next === this.state) return;
    this.state = next;
    this.listeners.forEach((l) => l());
  }
  private clear(): void {
    if (this.timer) clearTimeout(this.timer);
    if (this.botTimer) clearTimeout(this.botTimer);
    this.timer = this.botTimer = null;
  }

  private commit(r: MatchResult): boolean {
    if (!r.ok) { this.dispatch({ type: 'server_error', message: r.reason.replace(/_/g, ' ') }); return false; }
    this.match = r.state;
    this.dispatch({ type: 'update', payload: { events: r.events, state: r.state } });
    if (r.state.phase === 'resolved') {
      this.clear();
      this.dispatch({ type: 'game_over', payload: { winner: r.state.winner, reason: r.state.endReason === 'forfeit' ? 'forfeit' : r.state.endReason === 'safety' ? 'draw' : 'game_over' } });
      return true;
    }
    this.arm();
    return true;
  }

  /** The server's job online: one timer for what is due next, and the bot's turn. */
  private arm(): void {
    this.clear();
    if (this.stopped) return;
    const st = status(this.match);
    if (st.over) return;
    const kind = st.phase === 'awaiting_ready' ? 'ready' : 'shot';
    const at = (kind === 'ready' ? st.readyDeadline : st.shotDeadline)!;
    this.timer = setTimeout(() => this.commit(applyTimeout(this.match, kind, Date.now())), Math.max(0, at - Date.now()));
    if (this.match.players[this.match.turn] === BOT) this.botTurn();
  }

  private botTurn(): void {
    const m = this.match;
    if (m.phase === 'awaiting_ready') {
      const wait = Math.max(0, status(m).readyAvailableAt! - Date.now()) + 600;
      this.botTimer = setTimeout(() => this.commit(applyReady(this.match, BOT, Date.now())), wait);
      return;
    }
    this.botTimer = setTimeout(() => {
      const mm = this.match;
      const bow = BOWS[Math.floor(Math.random() * BOWS.length)]!;
      const arrow = ARROWS[Math.floor(Math.random() * ARROWS.length)]!;
      const aim = suggestedAim(mm.scene, bow.id, arrow.id, 1) ?? { yawDeg: 0, pitchDeg: 3 };
      const noise = () => (Math.random() + Math.random() + Math.random() - 1.5) * 0.18;
      this.commit(applyShot(mm, BOT, { bowId: bow.id, arrowId: arrow.id, yawDeg: aim.yawDeg + noise(), pitchDeg: aim.pitchDeg + noise(), draw: 1, holdMs: 1200 }, { nowMs: Date.now(), secretSeed: Math.floor(Math.random() * 4294967296) }));
    }, 2500);
  }

  ready = (): void => { if (this.state.phase === 'playing') this.commit(applyReady(this.match, ME, Date.now())); };
  shoot = (input: ShotInput): void => {
    if (this.state.phase !== 'playing') return;
    this.commit(applyShot(this.match, ME, input, { nowMs: Date.now(), secretSeed: Math.floor(Math.random() * 4294967296) }));
  };
  leaveQueue = (): void => {};
  findMatch = (): void => {};
  retryJoin = (): void => {};
  dismissNotice = (): void => this.dispatch({ type: 'notice', message: null });
}
