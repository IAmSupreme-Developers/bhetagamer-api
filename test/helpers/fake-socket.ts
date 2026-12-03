/**
 * A stand-in for a socket.io Socket and Namespace, so the REAL handlers can be exercised without a network, a database or Redis.
 * A test "sends" an event with `socket.fire(event, payload)` and reads what the server sent back with `socket.last(event)`.
 */
type Handler = (...args: any[]) => unknown;

export class FakeSocket {
  handlers = new Map<string, Handler>();
  sent: Array<{ event: string; payload: any }> = [];
  rooms = new Set<string>();
  data: Record<string, any> = {};
  handshake: { auth: Record<string, unknown> } = { auth: {} };
  /** Packet middleware registered with socket.use() (the read-only gate for spectator tokens). */
  gates: Array<(packet: unknown[], next: (err?: Error) => void) => void> = [];

  constructor(public id: string, session?: Record<string, unknown>) {
    if (session) this.data.session = session;
  }

  on(event: string, fn: Handler) { this.handlers.set(event, fn); return this; }
  emit(event: string, payload?: unknown) { this.sent.push({ event, payload }); return true; }
  join(room: string) { this.rooms.add(room); }
  leave(room: string) { this.rooms.delete(room); }
  use(fn: (packet: unknown[], next: (err?: Error) => void) => void) { this.gates.push(fn); }

  /** Would this packet get past the socket's gates and reach a handler? */
  passesGates(event: string, payload?: unknown): boolean {
    let passed = true;
    for (const gate of this.gates) {
      let called = false;
      gate([event, payload], () => { called = true; });
      if (!called) { passed = false; break; }
    }
    return passed;
  }

  /** The client sends `event`. */
  async fire(event: string, payload?: unknown) { await this.handlers.get(event)?.(payload); }
  /** The last thing the server sent this socket under `event`. */
  last(event: string) { return [...this.sent].reverse().find((m) => m.event === event)?.payload; }
  all(event: string) { return this.sent.filter((m) => m.event === event).map((m) => m.payload); }
  errors() { return this.all('error').map((e) => e?.message as string); }
}

export class FakeNamespace {
  emitted: Array<{ to: string; event: string; payload: any }> = [];
  name = '/test';
  to(target: string) { return { emit: (event: string, payload?: unknown) => { this.emitted.push({ to: target, event, payload }); return true; } }; }
  sentTo(target: string, event: string) { return this.emitted.filter((m) => m.to === target && m.event === event).map((m) => m.payload); }
  all(event: string) { return this.emitted.filter((m) => m.event === event).map((m) => m.payload); }
}

/** A verified session, as attachSessionAuth would have put it on the socket. */
export const sessionFor = (playerId: string, sessionId: string, role: 'player' | 'spectator' = 'player') => ({
  sessionId, tenantId: 'tenant-a', game: 'ludo', mode: 'live', matchType: 'hosted', playerId, role, isBot: false,
});
