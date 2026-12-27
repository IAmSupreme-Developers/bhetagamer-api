/**
 * The `game.ended` webhook of a connect4 match carries the match record: `moves` (the columns dropped into, oldest first),
 * `snapshot` (the final { rows, cols, winLength, board, turn }) and `rulesVersion`. Real sockets, the real handlers and the
 * real webhook code; only `fetch` is replaced, to catch what would be POSTed to the tenant.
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
import type { AddressInfo } from 'node:net';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Server } from 'socket.io';
import { io as connect, type Socket as ClientSocket } from 'socket.io-client';

/* eslint-disable @typescript-eslint/no-explicit-any */
const realFetch = globalThis.fetch;
const hooks: Array<{ event: string; body: any }> = [];
let httpServer: http.Server;
let io: Server;
let port = 0;
let service: any;
let owner: any;
let recordForWebhook: (game: string, room: any) => Record<string, unknown> | undefined;
let registerWebhookRecord: (game: string, build: (room: any) => Record<string, unknown>) => void;
let pkg: any;
const open: ClientSocket[] = [];

before(async () => {
  // Webhook POSTs are caught; everything else (the socket clients use their own transport) gets a harmless empty answer.
  globalThis.fetch = (async (url: any, init?: any) => {
    if (String(url).startsWith('http://tenant.test/')) {
      hooks.push({ event: init.headers['X-BetaGamer-Event'], body: JSON.parse(init.body) });
    }
    return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  service = await import('../src/lib/gaas/service');
  owner = await import('../src/lib/gaas/owner');
  ({ recordForWebhook, registerWebhookRecord } = await import('../src/lib/games/shared/session'));
  pkg = await import('@beta-gamer/connect4');
  httpServer = http.createServer();
  io = new Server(httpServer, { path: '/socket/io', serverClient: false } as any);
  (await import('../src/lib/games/connect4/socket-handlers')).initializeConnect4Handlers(io);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  port = (httpServer.address() as AddressInfo).port;
});

after(async () => {
  globalThis.fetch = realFetch;
  for (const s of open) s.disconnect();
  await new Promise<void>((resolve) => io.close(() => resolve()));
});

class Client {
  log: Array<{ event: string; payload: any }> = [];
  constructor(public socket: ClientSocket, public playerId: string) {
    socket.onAny((event: string, payload: any) => this.log.push({ event, payload }));
    open.push(socket);
  }
  emit(event: string, payload?: unknown) { this.socket.emit(event, payload); }
  async next(event: string, ms = 5000): Promise<any> {
    const t = Date.now();
    for (;;) {
      const hit = this.log.find((m) => m.event === event);
      if (hit) return hit.payload;
      if (Date.now() - t > ms) throw new Error(`timed out waiting for "${event}"`);
      await new Promise((r) => setTimeout(r, 15));
    }
  }
}

async function seat(id: string) {
  const { session, tokens } = await service.createSession(owner.getOwnerTenant(), 'connect4', [{ id, displayName: id }], 'live', 'private');
  const socket = connect(`http://127.0.0.1:${port}/connect4`, { path: '/socket/io', auth: { token: tokens[id] }, transports: ['websocket'], reconnection: false });
  const client = new Client(socket, id);
  await new Promise<void>((res, rej) => { socket.on('connect', () => res()); socket.on('connect_error', rej); });
  return { client, sessionId: session.id as string };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The queue way in (matchmaking:join; the matchmaker pairs them after its short countdown). */
async function startQueued(tag: string) {
  const a = await seat(`${tag}-a`);
  const b = await seat(`${tag}-b`);
  for (const p of [a, b]) p.client.emit('matchmaking:join', { username: p.client.playerId, playerId: p.client.playerId, sessionId: p.sessionId });
  const [sa] = await Promise.all([a.client.next('game:started', 10000), b.client.next('game:started', 10000)]);
  const [red, yellow] = sa.color === 'red' ? [a.client, b.client] : [b.client, a.client];
  return { red, yellow, roomId: sa.roomId as string };
}

async function endedHook(matchId: string) {
  const t = Date.now();
  for (;;) {
    const hit = hooks.find((h) => h.event === 'game.ended' && h.body.data.matchId === matchId);
    if (hit) return hit.body.data;
    if (Date.now() - t > 5000) throw new Error('no game.ended webhook was sent');
    await sleep(25);
  }
}

test('a won match (queue): game.ended carries every column, oldest first, with the final board', async () => {
  const { red, yellow, roomId } = await startQueued('win');
  // red stacks column 0 four high while yellow plays column 1: red wins on the seventh move
  const plays: Array<[Client, number]> = [[red, 0], [yellow, 1], [red, 0], [yellow, 1], [red, 0], [yellow, 1], [red, 0]];
  for (const [who, column] of plays) {
    who.emit('game:move', { roomId, column, playerId: who.playerId });
    await sleep(60);
  }
  const data = await endedHook(roomId);
  assert.equal(data.result.reason, 'Four in a row!');
  assert.deepEqual(data.moves, [0, 1, 0, 1, 0, 1, 0]);
  assert.equal(data.rulesVersion, pkg.RULES_VERSION);
  assert.deepEqual([data.snapshot.rows, data.snapshot.cols, data.snapshot.winLength], [6, 7, 4]);
  // the columns alone rebuild the snapshot with the shared rules
  let state = pkg.initialState();
  for (const column of data.moves) state = pkg.applyMove(state, { column }).state;
  assert.deepEqual(state, data.snapshot);
  assert.deepEqual(pkg.status(data.snapshot).winningCells, [14, 21, 28, 35]);
});

test('a queued match that ends by resignation still sends the columns played so far', async () => {
  const { red, yellow, roomId } = await startQueued('resign');
  red.emit('game:move', { roomId, column: 3, playerId: red.playerId });
  await sleep(80);
  yellow.emit('game:resign', { roomId, playerId: yellow.playerId });
  const data = await endedHook(roomId);
  assert.equal(data.result.reason, 'resignation');
  assert.deepEqual(data.moves, [3]);
  assert.equal(data.snapshot.board[38], 'red', 'row 5, column 3 (the bottom of column 3)');
  assert.equal(data.snapshot.turn, 'yellow');
});

test('a match with no moves sends an empty list, not a missing field', async () => {
  const { red, roomId } = await startQueued('none');
  red.emit('game:resign', { roomId, playerId: red.playerId });
  const data = await endedHook(roomId);
  assert.deepEqual(data.moves, []);
  assert.deepEqual(data.snapshot, pkg.initialState());
});

test('a game that registered nothing adds nothing, and a builder that throws never blocks the report', () => {
  assert.equal(recordForWebhook('chess', { moveHistory: [{ column: 1 }], gameData: {} }), undefined);
  assert.equal(recordForWebhook('connect4', undefined), undefined);
  registerWebhookRecord('zz-broken', () => { throw new Error('boom'); });
  assert.equal(recordForWebhook('zz-broken', { moveHistory: [], gameData: {} }), undefined);
});

test('stored moves that are not a legal game fall back to the room\'s own board instead of failing', () => {
  const board = new Array(42).fill(null); board[40] = 'red';
  const room = { moveHistory: [{ column: 9 }], gameData: { board, currentPlayer: 'yellow' } };
  const out: any = recordForWebhook('connect4', room);
  assert.deepEqual(out.moves, [9]);
  assert.deepEqual(out.snapshot, { rows: 6, cols: 7, winLength: 4, board, turn: 'yellow' });
  assert.equal(out.rulesVersion, pkg.RULES_VERSION);
});
