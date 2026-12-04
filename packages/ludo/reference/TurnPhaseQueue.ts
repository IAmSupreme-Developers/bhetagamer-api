import type { Namespace } from 'socket.io';

// ─── Phase types ──────────────────────────────────────────────────────────────
// duration → server clock auto-advances after `ms` — no user input expected
// input    → waits for user action; server auto-acts or forfeits after `timeoutMs`

export type TurnPhase =
  | { name: string; kind: 'duration'; ms: number }
  | { name: string; kind: 'input'; timeoutMs: number; onTimeout: 'auto_act' | 'forfeit' };

// ─── Standard Ludo turn sequence ─────────────────────────────────────────────
export const LUDO_TURN_PHASES: TurnPhase[] = [
  { name: 'roll_prompt',   kind: 'input',    timeoutMs: 10_000, onTimeout: 'auto_act' },
  { name: 'roll_animation',kind: 'duration', ms: 1_200 },
  { name: 'show_number',   kind: 'duration', ms: 600 },
  { name: 'choose_pawn',   kind: 'input',    timeoutMs: 15_000, onTimeout: 'auto_act' },
  { name: 'pawn_animate',  kind: 'duration', ms: 500 },
];

// Phases used when no movable tokens exist (auto-pass turn)
export const LUDO_AUTOPASS_PHASES: TurnPhase[] = [
  { name: 'roll_prompt',   kind: 'input',    timeoutMs: 10_000, onTimeout: 'auto_act' },
  { name: 'roll_animation',kind: 'duration', ms: 1_200 },
  { name: 'show_number',   kind: 'duration', ms: 600 },
];

// Phases appended when a capture occurs
export const LUDO_CAPTURE_PHASE: TurnPhase =
  { name: 'capture_animate', kind: 'duration', ms: 400 };

// ─── TurnPhaseQueue ───────────────────────────────────────────────────────────
export class TurnPhaseQueue {
  private phases:  TurnPhase[]        = [];
  private current: number             = 0;
  private timer?:  ReturnType<typeof setTimeout>;
  private roomId:  string             = '';
  private ns:      Namespace | null   = null;
  private onInputTimeout?: () => void;

  /** Load a new phase list and immediately start the first phase. */
  start(
    roomId: string,
    ns: Namespace,
    phases: TurnPhase[],
    onInputTimeout?: () => void,
  ): void {
    this.clear();
    this.phases          = phases;
    this.current         = 0;
    this.roomId          = roomId;
    this.ns              = ns;
    this.onInputTimeout  = onInputTimeout;
    this.run();
  }

  /** Call this when a player completes an input phase (e.g. rolls dice, picks a token). */
  confirm(): void {
    const phase = this.phases[this.current];
    if (!phase || phase.kind !== 'input') return;
    clearTimeout(this.timer);
    this.current++;
    this.run();
  }

  /** Stop everything — call on room end, disconnect, forfeit. */
  clear(): void {
    clearTimeout(this.timer);
    this.timer   = undefined;
    this.phases  = [];
    this.current = 0;
  }

  currentPhaseName(): string | null {
    return this.phases[this.current]?.name ?? null;
  }

  private run(): void {
    const phase = this.phases[this.current];
    if (!phase) return; // all phases done

    this.ns?.to(this.roomId).emit('ludo:phase', { name: phase.name });

    if (phase.kind === 'duration') {
      this.timer = setTimeout(() => {
        this.current++;
        this.run();
      }, phase.ms);
    } else {
      // input phase — fire auto-act or forfeit on timeout
      this.timer = setTimeout(() => {
        if (phase.onTimeout === 'auto_act') {
          this.onInputTimeout?.();
        }
        // forfeit case is handled externally via AFK timer
      }, phase.timeoutMs);
    }
  }
}
