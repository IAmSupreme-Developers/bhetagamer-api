/**
 * @description Defers a synchronous minimax computation to the next event loop
 * tick via `setImmediate`, preventing it from blocking socket.io heartbeats
 * and other I/O on the main thread.
 *
 * Why not a Worker thread?
 * Next.js does not compile worker files — the `.js` output never exists at
 * runtime, causing silent null returns. `setImmediate` is the pragmatic
 * alternative: it yields to I/O between moves without the build complexity.
 *
 * @param compute - Synchronous function that runs minimax and returns a SAN move string or null.
 * @param timeoutMs - Hard timeout in ms. Resolves null if compute takes too long. Default 50s.
 * @returns Promise resolving to the best move SAN, or null on timeout/error.
 */
export function runMinimaxAsync(
  compute: () => string | null,
  timeoutMs = 50_000
): Promise<string | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    setImmediate(() => {
      try {
        clearTimeout(timer);
        resolve(compute());
      } catch {
        clearTimeout(timer);
        resolve(null);
      }
    });
  });
}
