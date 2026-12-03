/**
 * Redis client for the write-through room cache (PENDING.md #5 Phase 2).
 *
 * Scope note: this is NOT a true async RoomStore. The in-memory Maps in
 * GameStateManager remain the synchronous source of truth for every read —
 * zero call-site changes across the 27 files that use gameStateManager.
 * Every mutation also fires an async write here, tracked so a deploy can
 * drain them before the process exits. See COMPLETED.md for the full
 * writeup of why a literal "swap the implementation" isn't possible
 * (RoomStore's methods are synchronous; real Redis I/O is not).
 *
 * Upstash-specific notes:
 *  - Connect via the TCP/rediss:// endpoint (Upstash exposes both a REST
 *    API and a real Redis-protocol endpoint — this uses the latter via
 *    node-redis, so standard commands/pipelining work as normal).
 *  - Upstash does not reliably support keyspace notifications, which is
 *    part of why timers (afk-timers.ts, the AFK half of the reconnect
 *    story) are deliberately NOT moved to Redis TTLs in this pass — see
 *    the rehydrate() writeup in GameStateManager.ts.
 */

import { createClient, type RedisClientType } from 'redis';

let client: RedisClientType | null = null;

// Every in-flight write registers itself here and removes itself when it
// settles (success or failure). drainPendingWrites() awaits whatever's
// left at shutdown time instead of trusting a fire-and-forget write to
// have landed "by luck" before the process exits.
const pendingWrites = new Set<Promise<void>>();

export function getRedis(): RedisClientType {
  if (!client) {
    const url = process.env.REDIS_URL;
    if (!url) {
      throw new Error(
        '[redis] REDIS_URL is not set. Point it at your Upstash rediss:// endpoint.'
      );
    }
    client = createClient({ url });
    client.on('error', (err) => console.error('[redis] client error:', err));
  }
  return client;
}

let connecting: Promise<void> | null = null;

export async function connectRedis(): Promise<void> {
  const c = getRedis();
  if (c.isOpen) return;
  // Avoid a connect() race if multiple callers hit this before the first
  // connection resolves (e.g. rehydrate() running alongside an early write).
  if (!connecting) {
    connecting = c.connect().then(() => {
      console.log('[redis] connected');
    });
  }
  await connecting;
}

/**
 * Fire-and-forget a write, but track it so drainPendingWrites() can wait
 * for it at shutdown. A failed write is logged, never thrown back at the
 * caller — the in-memory Map is still correct for this process's own
 * lifetime; only a *restart* depends on the write having landed.
 */
export function trackWrite(promise: Promise<unknown>): void {
  const wrapped: Promise<void> = promise.then(
    () => undefined,
    (err) => {
      console.error('[redis] write failed (will be missing on next rehydrate):', err);
    }
  );
  pendingWrites.add(wrapped);
  wrapped.finally(() => pendingWrites.delete(wrapped));
}

/**
 * Await every write still in flight, up to timeoutMs. Call this from the
 * SIGTERM/SIGINT handler AFTER the server has stopped accepting new
 * socket events, so nothing new is being queued while draining.
 *
 * This is the actual "deploys don't lose matches" guarantee — without it,
 * the process could exit mid-write on every single deploy, and it would
 * only ever look fine locally where writes complete in under a millisecond.
 */
export async function drainPendingWrites(timeoutMs = 8_000): Promise<void> {
  if (pendingWrites.size === 0) return;
  const count = pendingWrites.size;
  console.log(`[redis] draining ${count} pending write(s) before shutdown...`);

  let timedOut = false;
  const timeout = new Promise<void>((resolve) => {
    setTimeout(() => {
      timedOut = true;
      resolve();
    }, timeoutMs);
  });

  await Promise.race([
    Promise.allSettled([...pendingWrites]).then(() => undefined),
    timeout,
  ]);

  if (timedOut) {
    console.warn(
      `[redis] drain timed out after ${timeoutMs}ms with ${pendingWrites.size}/${count} ` +
      `write(s) still pending — those will be missing on next rehydrate.`
    );
  } else {
    console.log(`[redis] drained ${count} pending write(s)`);
  }
}

export async function disconnectRedis(): Promise<void> {
  if (client?.isOpen) {
    await client.quit();
  }
}
