/**
 * A bad message from one player must never be able to take the server down.
 *
 * server.ts shuts the process down on an unhandled rejection (on purpose). A live run on 1 Jan 2027 found that one logged-in player emitting
 * `matchmaking:join` with a null payload reached `data.playerId` in a tictactoe handler, the rejection was unhandled, and the whole game server
 * exited, for every match on it. The guard (src/lib/socket/guard.ts) now wraps every handler of every game.
 *
 *   part 1  the guard on its own: a handler that throws, or rejects, is contained, the sender is told, and the next message still works;
 *   part 2  server.ts installs it before any game registers its namespace;
 *   part 3  the real handlers of eight games get junk at every event they listen to: nothing escapes, and the server still accepts a new player.
 */
Object.assign(process.env, { NODE_ENV: 'test' });
process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://127.0.0.1:54321';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-key';
process.env.CONFIG_DB_SESSIONS = 'false';
process.env.CONFIG_DB_WEBHOOKS = 'false';
process.env.CONFIG_DB_USAGE = 'false';
process.env.GAAS_API_KEY = 'test-live-key-0123456789abcdef0123';
process.env.WEBHOOK_URL = 'http://tenant.test/hook';
process.env.WEBHOOK_SECRET = 'test-webhook-secret';

import http from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Server } from 'socket.io';
import { io as connect, type Socket as ClientSocket } from 'socket.io-client';

/* eslint-disable @typescript-eslint/no-explicit-any */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');

// things that must never escape a handler: they would shut the server down
const escaped: string[] = [];
const onRejection = (r: unknown) => { escaped.push(`unhandled rejection: ${(r as Error)?.message ?? String(r)}`); };
const onException = (e: Error) => { escaped.push(`uncaught exception: ${e?.message ?? String(e)}`); };

let guard: typeof import('../src/lib/socket/guard');
let httpServer: http.Server;
let io: Server;
let port = 0;
let service: any;
let owner: any;
const open: ClientSocket[] = [];

before(async () => {
  process.on('unhandledRejection', onRejection);
  process.on('uncaughtException', onException);
  guard = await import('../src/lib/socket/guard');
  service = await import('../src/lib/gaas/service');
  owner = await import('../src/lib/gaas/owner');
  httpServer = http.createServer();
  io = new Server(httpServer, { path: '/socket/io', serverClient: false } as any);
  guard.guardSockets(io); // exactly what server.ts does, before the games register their namespaces

  // part 1's own little namespace
  io.of('/guarded-demo').on('connection', (socket) => {
    socket.on('boom', () => { throw new Error('thrown on purpose'); });
    socket.once('boom-once', () => { throw new Error('thrown once on purpose'); });
    socket.on('reject', async () => { await sleep(1); throw new Error('rejected on purpose'); });
    socket.on('null-payload', (data: { playerId: string }) => { socket.emit('seen', data.playerId); });
    socket.on('echo', (data: unknown, ack?: (v: unknown) => void) => { if (typeof ack === 'function') ack({ echoed: data }); });
  });

  // part 3: the real handlers
  (await import('../src/lib/games/tictactoe/socket-handlers')).initializeTicTacToeHandlers(io);
  (await import('../src/lib/games/connect4/socket-handlers')).initializeConnect4Handlers(io);
  (await import('../src/lib/games/checkers/socket-handlers')).initializeCheckersHandlers(io);
  (await import('../src/lib/games/chess/socket-handlers')).initializeChessGameHandlers(io);
  (await import('../src/lib/games/pool/socket-handlers')).initializePoolHandlers(io);
  (await import('../src/lib/games/archery/socket-handlers')).initializeArcheryHandlers(io);
  (await import('../src/lib/games/chkobe/socket-handlers')).initializeChkobeHandlers(io);
  (await import('../src/lib/games/ludo/socket-handlers')).initializeLudoHandlers(io);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  port = (httpServer.address() as AddressInfo).port;
});

after(async () => {
  process.off('unhandledRejection', onRejection);
  process.off('uncaughtException', onException);
  guard.onCaughtHandlerError(null);
  for (const s of open) s.disconnect();
  await new Promise<void>((resolve) => io.close(() => resolve()));
});

function client(ns: string, token?: string): Promise<ClientSocket> {
  const socket = connect(`http://127.0.0.1:${port}/${ns}`, { path: '/socket/io', ...(token ? { auth: { token } } : {}), transports: ['websocket'], reconnection: false });
  open.push(socket);
  return new Promise((res, rej) => { socket.on('connect', () => res(socket)); socket.on('connect_error', rej); });
}

// ───────────────────────────── part 1: the guard on its own ─────────────────────────────

test('a handler that throws is contained: the sender is told, nothing escapes, and the very next message still works', async () => {
  const caught: Array<{ namespace: string; event: string; message: string }> = [];
  guard.onCaughtHandlerError((e) => caught.push(e));
  const c = await client('guarded-demo');
  const errors: any[] = [];
  c.on('error', (e: any) => errors.push(e));
  c.emit('boom');
  await sleep(150);
  assert.deepEqual(errors.map((e) => e.code), ['BAD_REQUEST'], 'the sender is told, with the code the games already use for a refusal');
  assert.deepEqual(caught.map((e) => [e.namespace, e.event, e.message]), [['/guarded-demo', 'boom', 'thrown on purpose']]);
  const back = await new Promise<any>((res) => c.emit('echo', { a: 1 }, res));
  assert.deepEqual(back, { echoed: { a: 1 } }, 'the connection is alive and a normal message is answered (acks still work)');
  assert.deepEqual(escaped, [], 'nothing escaped to the process');
});

test('a handler registered with once() is guarded too', async () => {
  const caught: string[] = [];
  guard.onCaughtHandlerError((e) => caught.push(e.event + ':' + e.message));
  const c = await client('guarded-demo');
  c.emit('boom-once');
  await sleep(150);
  assert.deepEqual(caught, ['boom-once:thrown once on purpose']);
  assert.deepEqual(escaped, []);
});

test('a handler whose promise rejects is contained the same way', async () => {
  const caught: string[] = [];
  guard.onCaughtHandlerError((e) => caught.push(e.event + ':' + e.message));
  const c = await client('guarded-demo');
  const errors: any[] = [];
  c.on('error', (e: any) => errors.push(e));
  c.emit('reject');
  await sleep(200);
  assert.deepEqual(caught, ['reject:rejected on purpose']);
  assert.deepEqual(errors.map((e) => e.code), ['BAD_REQUEST']);
  assert.deepEqual(escaped, []);
});

test('the exact bug that was found: a null payload read as data.playerId is contained (it used to shut the server down)', async () => {
  const c = await client('guarded-demo');
  c.emit('null-payload', null);
  c.emit('null-payload', undefined);
  c.emit('null-payload', 42);
  await sleep(200);
  assert.deepEqual(escaped, []);
  const back = await new Promise<any>((res) => c.emit('echo', 'still here', res));
  assert.deepEqual(back, { echoed: 'still here' });
});

test('containing errors does not change what a handler returns or how many times it runs', async () => {
  const c = await client('guarded-demo');
  const results: any[] = [];
  for (let i = 0; i < 5; i++) results.push(await new Promise<any>((res) => c.emit('echo', i, res)));
  assert.deepEqual(results.map((r) => r.echoed), [0, 1, 2, 3, 4]);
});

test('a flood of bad messages cannot flood the log: at most 30 lines a minute', async () => {
  const lines: string[] = [];
  const realError = console.error;
  console.error = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
  try {
    const c = await client('guarded-demo');
    for (let i = 0; i < 200; i++) c.emit('boom');
    await sleep(600);
  } finally { console.error = realError; }
  assert.ok(lines.filter((l) => l.includes('[socket]')).length <= 30, `${lines.length} lines logged`);
});

// ───────────────────────────── part 2: server.ts installs it, first ─────────────────────────────

test('server.ts installs the guard after Socket.IO is created and before the first game registers its namespace', () => {
  const server = src('server.ts');
  const created = server.indexOf('getSocketIO(server)');
  const guarded = server.indexOf('guardSockets(socketServer)');
  const firstGame = server.search(/initialize\w+Handlers\(socketServer\)/);
  assert.ok(created > 0 && guarded > created, 'guardSockets comes after getSocketIO');
  assert.ok(firstGame > guarded, 'and before the first initialize...Handlers: a namespace created earlier would not be guarded');
  // every game initialised in server.ts is initialised after it
  for (const m of server.matchAll(/initialize\w+Handlers\(socketServer\)/g)) assert.ok(m.index! > guarded, m[0]);
});

// ───────────────────────────── part 3: junk at every event of every game ─────────────────────────────

const GAMES = ['tictactoe', 'connect4', 'checkers', 'chess', 'pool', 'archery', 'chkobe', 'ludo'] as const;

/** Every event name a game (or the shared base) listens to, read from the source, so a new event is covered without anyone remembering to add it. */
function eventsOf(game: string): string[] {
  const names = new Set<string>();
  const walk = (d: string): string[] => readdirSync(join(__dirname, '..', d), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(`${d}/${e.name}`) : /\.ts$/.test(e.name) ? [`${d}/${e.name}`] : []);
  for (const f of [...walk(`src/lib/games/${game}`), 'src/lib/games/shared/multi/socket-base.ts']) {
    for (const m of src(f).matchAll(/socket\.on\(\s*['"]([a-zA-Z0-9_:.-]+)['"]/g)) names.add(m[1]!);
  }
  return [...names].filter((e) => !/^(disconnect|disconnecting|connect|error)$/.test(e)).sort();
}

const JUNK: unknown[] = [
  null, undefined, 0, -1, 1e308, NaN, 'x', 'x'.repeat(100_000), true, [], [[]], {}, { roomId: { $ne: 1 } },
  { roomId: [1, 2], playerId: { toString: 1 } }, JSON.parse('{"__proto__":{"x":1},"roomId":"nope","playerId":"nope"}'),
  { roomId: 'nope', playerId: 'nope', position: 'a', column: -1, row: 1e9, from: null, to: [], move: { from: 1 }, username: null, sessionId: {} },
];

test('junk at every event of eight real games: nothing escapes to the process, the guard contains what throws, and the server still takes a new player', async (t) => {
  const caught = new Map<string, string>();
  guard.onCaughtHandlerError((e) => caught.set(`${e.namespace} ${e.event}`, e.message));
  const realError = console.error;
  console.error = () => { /* the contained errors are reported at the end, not 3 000 times */ };
  let emits = 0;
  try {
    for (const game of GAMES) {
      const id = `junk-${game}`;
      const { tokens } = await service.createSession(owner.getOwnerTenant(), game, [{ id, displayName: id }], 'live', 'private', 'live');
      const c = await client(game, tokens[id]);
      for (const ev of eventsOf(game)) {
        for (const j of JUNK) { c.emit(ev, j); emits++; }
        await sleep(8);
      }
      await sleep(300);
      c.disconnect();
    }
    await sleep(1000);
  } finally { console.error = realError; }
  t.diagnostic(`${emits} junk messages; the guard contained an error in ${caught.size} handler(s): ${[...caught.keys()].join(' | ')}`);
  assert.deepEqual(escaped, [], 'nothing reached the process');
  assert.ok(caught.has('/tictactoe matchmaking:join'), 'the guard is really in the path of the real handlers (the handler that used to crash the server is contained)');
  // the server is alive: a brand new player connects and is seated
  const id = 'junk-after';
  const { tokens } = await service.createSession(owner.getOwnerTenant(), 'tictactoe', [{ id, displayName: id }], 'live', 'private', 'live');
  const fresh = await client('tictactoe', tokens[id]);
  assert.equal(fresh.connected, true);
});
