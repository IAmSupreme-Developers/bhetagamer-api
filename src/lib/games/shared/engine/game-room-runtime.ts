/**
 * The reusable "console" every GameEngine "cartridge" plugs into — one
 * implementation, hosts any engine, branches on engine.pacing in exactly
 * the two places that need to differ. See docs/5/06 for the full design
 * writeup and the plain-English explanation, docs/5/08 for why
 * 'resolution-phase' takes the identical path as 'turn-based' here.
 *
 * This is also where docs/5/04's persistence-policy split becomes
 * structural instead of a convention: an engine never calls
 * store.setGameData itself — only this runtime does, and only on the
 * branch where that's correct. An engine has no way to accidentally
 * cause a 20Hz Redis write storm, because it never gets the chance to.
 */

import type { RoomStore, BaseGameData } from '../../../game-engine-multi/GameStateManager';
import type { GameEngine, GameOverResult } from './game-engine';
import { EventBus } from './event-bus';
import { startTickLoop, type TickLoopHandle } from '../realtime/tick-loop';

// Real-time tick rate — see docs/5/02 for why 20Hz, not 60Hz, is the
// starting point. One constant, not per-room configurable yet; raising
// it for a specific game later is a one-line change here, not a
// redesign, if that ever turns out to be needed.
const REALTIME_TICK_MS = 50; // 20Hz

export class GameRoomRuntime<TState, TInput, TConfig> {
  private state!: TState;
  readonly bus = new EventBus();
  private bufferedInputs = new Map<string, TInput>();
  private tickHandle: TickLoopHandle | null = null;
  private ended = false;
  private pendingGameOver: GameOverResult | null = null;

  // Longer than the reference fight-arena engine's own longest post-hit
  // animation (hurt: 250ms) plus margin for a slightly-delayed snapshot
  // reaching the client. Not engine-specific — any future real-time
  // engine's finishing animation gets the same grace, tune per-game
  // later only if 400ms turns out wrong for something with longer
  // animations than this.
  private static readonly END_GRACE_MS = 400;

  constructor(
    private roomId: string,
    private engine: GameEngine<TState, TInput, TConfig>,
    private store: RoomStore, // the EXISTING GameStateManager/RoomStore, unchanged
  ) {}

  start(groups: string[][], config: TConfig): void {
    this.state = this.engine.initialize(groups, config);
    this.persist(); // once, at creation — same as today's room creation
    if (this.engine.pacing === 'realtime') {
      this.tickHandle = startTickLoop(REALTIME_TICK_MS, (deltaMs) => this.onTick(deltaMs));
    }
    this.bus.emit({ type: 'room:started' });
  }

  handleInput(playerId: string, input: TInput): void {
    if (this.ended) return;
    if (this.engine.validateInput && !this.engine.validateInput(this.state, playerId, input)) {
      return; // dropped silently — docs/5/03
    }

    if (this.engine.pacing === 'realtime') {
      this.bufferedInputs.set(playerId, input); // NOT applied now — docs/5/02, applied on next tick
      return;
    }

    // turn-based / resolution-phase — apply immediately, event-driven,
    // exactly like today's game:move handlers.
    this.state = this.engine.processInput(this.state, playerId, input, this.bus);
    this.afterStateChange(/* persist */ true);
    this.bus.emit({ type: 'state:changed' }); // socket-wiring adapter (docs/5/07) listens here
  }

  private onTick(deltaMs: number): void {
    if (this.ended) return;

    for (const [playerId, input] of this.bufferedInputs) {
      this.state = this.engine.processInput(this.state, playerId, input, this.bus);
    }
    this.bufferedInputs.clear();

    if (this.engine.tick) this.state = this.engine.tick(this.state, deltaMs, this.bus);

    this.afterStateChange(/* persist */ false); // realtime NEVER persists per-tick — docs/5/04, enforced structurally here
    this.bus.emit({ type: 'tick:complete' }); // socket-wiring adapter broadcasts realtime:snapshot on this
  }

  private afterStateChange(persist: boolean): void {
    if (persist) this.persist();

    if (this.pendingGameOver) return; // already decided — see onTick, just running out the grace period below

    const result = this.engine.checkGameOver(this.state);
    if (result) {
      if (this.engine.pacing === 'realtime') {
        // Real-time games have an in-flight animation to let finish —
        // ending the instant health hits 0 cuts the killing blow's swing
        // and the victim's hurt stagger off mid-frame, since stopping the
        // tick loop stops broadcasting entirely. Same instinct as
        // endGame()'s existing 5s delay before deleting a finished room
        // (GameStateManager.ts), applied one layer earlier: know the
        // outcome immediately, but don't announce/stop until a few more
        // ticks have let the animation actually play out.
        this.pendingGameOver = result;
        setTimeout(() => {
          this.bus.emit({ type: 'game:over', result });
          this.end(result);
        }, GameRoomRuntime.END_GRACE_MS);
      } else {
        // Turn-based/resolution-phase: no in-flight animation concern in
        // the same way, end immediately as before.
        this.bus.emit({ type: 'game:over', result });
        this.end(result);
      }
    }
  }

  private persist(): void {
    this.store.setGameData(this.roomId, this.engine.serialize(this.state) as BaseGameData);
  }

  getStateSnapshot(forPlayerId?: string): unknown {
    return this.engine.serialize(this.state, forPlayerId);
  }

  getReconnectPayload(playerId: string): unknown {
    return this.engine.getReconnectPayload?.(this.state, playerId);
  }

  /**
   * Force-stops this runtime WITHOUT going through the normal win-
   * condition path — no game:over emitted (nobody's left to hear it),
   * no store.endGame() call (the caller — GameStateManager.deleteRoom,
   * via the onRoomRemoved hook — is already mid-cleanup of the room
   * record itself; calling endGame() again from here would be
   * redundant and re-entrant, since endGame() itself schedules another
   * deleteRoom() call 5 seconds later). Exists specifically for the
   * "all players disconnected and never came back" case — see
   * GameStateManager.ts's RealtimeGameOptions.onRoomRemoved for the
   * full explanation of the real, live-observed gap this closes
   * (orphaned tick loops running forever, discovered via repeated
   * "server overloaded" warnings on a running VPS).
   */
  abandon(): void {
    if (this.ended) return;
    this.ended = true;
    if (this.tickHandle) { this.tickHandle.stop(); this.tickHandle = null; }
    this.bus.clear();
  }

  private end(result: GameOverResult): void {
    if (this.ended) return;
    const winner = Array.isArray(result.winner) ? result.winner[0] : result.winner ?? undefined;
    this.abandon(); // stops the tick loop, clears the bus, marks ended — same shared cleanup abandon() does, just reached from the normal win path instead of the disconnect path
    this.store.endGame(this.roomId, winner);
  }
}