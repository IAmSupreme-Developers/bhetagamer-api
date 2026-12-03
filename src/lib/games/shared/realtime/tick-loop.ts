/**
 * Authoritative server tick loop. One instance per active real-time room.
 *
 * NOT requestAnimationFrame — that's a browser API tied to display
 * refresh rate, doesn't exist in Node, and wouldn't be authoritative
 * even if it did (see docs/5/03 — the server has to be the one deciding
 * time, not something driven by a client's monitor).
 *
 * NOT plain setInterval either. Two real problems with setInterval here:
 *
 * 1. Drift: if a tick's own work occasionally takes longer than the
 *    interval, setInterval doesn't correct for that — it just keeps
 *    firing on its original schedule, so ticks can bunch up or fall
 *    permanently behind wall-clock time.
 * 2. Variable timestep: setInterval gives you "roughly every N ms," not
 *    a value you can rely on being exactly N. Feeding a physics/movement
 *    step a variable delta is a real, well-known source of simulation
 *    instability (an object can tunnel through a thin wall if one frame's
 *    delta happens to be unusually large, for example).
 *
 * What this does instead — the standard "fix your timestep" pattern used
 * by real game servers, not something invented for this codebase:
 * self-reschedule with setTimeout, measure actual elapsed wall-clock time
 * with process.hrtime (nanosecond precision, monotonic — immune to the
 * system clock being adjusted mid-match, unlike Date.now()), accumulate
 * it, and step the simulation in FIXED tickMs increments until the
 * accumulator drains. onTick always receives exactly tickMs, never a
 * variable value, regardless of how choppy the real wall-clock timing was.
 */

export interface TickLoopHandle {
    stop(): void;
  }
  
  // If the server falls more than this many ticks behind (a genuine
  // overload, not normal jitter), stop trying to catch up and drop the
  // excess instead. Without this cap, a single slow tick can cause the
  // next wake-up to have even more accumulated work to do, which makes
  // THAT tick slower too — a "spiral of death" that only ends when the
  // process is fully hung. Dropping time under real overload is a much
  // better failure mode than that.
  const MAX_CATCHUP_STEPS = 5;
  
  export function startTickLoop(
    tickMs: number,
    onTick: (deltaMs: number) => void,
  ): TickLoopHandle {
    let stopped = false;
    let accumulatorMs = 0;
    let lastTime = process.hrtime.bigint();
  
    function scheduleNext(delayMs: number): void {
      if (stopped) return;
      setTimeout(wake, Math.max(0, delayMs));
    }
  
    function wake(): void {
      if (stopped) return;
  
      const now = process.hrtime.bigint();
      const elapsedMs = Number(now - lastTime) / 1_000_000; // ns → ms
      lastTime = now;
      accumulatorMs += elapsedMs;
  
      let steps = 0;
      while (accumulatorMs >= tickMs && steps < MAX_CATCHUP_STEPS) {
        onTick(tickMs); // always exactly tickMs — the fixed part of "fixed timestep"
        accumulatorMs -= tickMs;
        steps++;
      }
  
      if (steps === MAX_CATCHUP_STEPS && accumulatorMs >= tickMs) {
        console.warn(
          `[tick-loop] dropped ~${Math.floor(accumulatorMs / tickMs)} tick(s) — ` +
          `server overloaded, catching up would make it worse`
        );
        accumulatorMs = 0;
      }
  
      // Correct the NEXT wake-up for however long this one's own work took,
      // instead of blindly scheduling +tickMs again (that's the actual
      // drift-correction step — everything above this line is timestep
      // fixing, this line is wall-clock drift correction).
      const workTimeMs = Number(process.hrtime.bigint() - now) / 1_000_000;
      scheduleNext(tickMs - workTimeMs);
    }
  
    scheduleNext(tickMs);
  
    return {
      stop() { stopped = true; },
    };
  }