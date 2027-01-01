/**
 * One guard around EVERY socket handler of EVERY game.
 *
 * Why it exists: server.ts shuts the whole process down on an unhandled rejection or uncaught exception (on purpose: after one, the process may be in an
 * inconsistent state). That made any bug in any socket handler fatal for every match on the server, and a bug a client can trigger is a way to take the
 * server down. Found by a live run on 1 Jan 2027: one logged-in player emitting `matchmaking:join` with a `null` payload reached
 * `data.playerId` in a handler, the rejection was unhandled, and the server exited.
 *
 * What it does: every `socket.on(event, handler)` that a game registers (they all register inside the namespace's `connection` callback, which
 * runs after namespace middleware) is wrapped so that a handler that throws, or returns a promise that rejects, is contained: the error is logged
 * (at most 30 lines a minute, so a flood of bad messages cannot also flood the log), the sender gets `error { code: 'BAD_REQUEST' }` (the event
 * the games already use for a refusal), and every other player and match carries on. The handler's own result is not changed.
 *
 * It is installed once, in server.ts, right after Socket.IO is created and BEFORE any game registers its namespace, so no game (ludo's and
 * fight-arena's included) needs to change. test/socket-guard.test.ts fails if server.ts stops installing it first.
 *
 * It does not replace validating a payload: a handler should still refuse a payload it cannot use. This is the net under all of them.
 */
import type { Namespace, Server, Socket } from 'socket.io';

export interface CaughtHandlerError {
  namespace: string;
  event: string;
  message: string;
}

let sink: ((e: CaughtHandlerError) => void) | null = null;
/** For tests: be told about every error the guard contained. Pass null to stop. */
export function onCaughtHandlerError(fn: ((e: CaughtHandlerError) => void) | null): void {
  sink = fn;
}

const LOG_PER_MINUTE = 30;
let windowStart = 0;
let logged = 0;

function contain(namespace: string, socket: Socket, event: string, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  try { sink?.({ namespace, event, message }); } catch { /* a test sink must not break the guard */ }
  const now = Date.now();
  if (now - windowStart > 60_000) { windowStart = now; logged = 0; }
  if (logged++ < LOG_PER_MINUTE) console.error(`[socket] the handler for "${event}" on ${namespace} threw and was contained: ${message}`);
  try { socket.emit('error', { message: 'That request could not be processed', code: 'BAD_REQUEST' }); } catch { /* the socket is already gone */ }
}

/** `handler`, but an error it throws (or rejects with) is contained instead of escaping. The return value is the handler's own. */
export function guardHandler<A extends unknown[]>(namespace: string, socket: Socket, event: string, handler: (...args: A) => unknown) {
  return function guarded(this: unknown, ...args: A): unknown {
    try {
      const result = handler.apply(this, args);
      if (result && typeof (result as Promise<unknown>).catch === 'function') {
        (result as Promise<unknown>).catch((err) => contain(namespace, socket, event, err));
      }
      return result;
    } catch (err) {
      contain(namespace, socket, event, err);
      return undefined;
    }
  };
}

/** Wrap every handler every game registers on every namespace created after this call. Call it before the games register their namespaces. */
export function guardSockets(io: Server): void {
  io.on('new_namespace', (ns: Namespace) => {
    ns.use((socket, next) => {
      type Register = (event: string, fn: (...a: unknown[]) => unknown) => Socket;
      for (const method of ['on', 'once'] as const) {
        const original = socket[method].bind(socket) as Register;
        (socket as unknown as Record<string, Register>)[method] = (event, fn) => original(event, guardHandler(ns.name, socket, event, fn));
      }
      next();
    });
  });
}
