/**
 * The `game.ended` webhook of a tictactoe match carries the match record: `moves` (bare cell numbers, oldest first),
 * `snapshot` (the final { board, turn }) and `rulesVersion`. Real sockets, the real
 * handlers and the real webhook code; only `fetch` is replaced, to catch what would be POSTed to the tenant.
 * Other games do not send `moves` yet (see GAMES_WITH_MOVES_IN_WEBHOOK in games/shared/session.ts).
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
  pkg = await import('@beta-gamer/tictactoe');
  httpServer = http.createServer();
  io = new Server(httpServer, { path: '/socket/io', serverClient: false } as any);
  (await import('../src/lib/games/tictactoe/socket-handlers')).initializeTicTacToeHandlers(io);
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
  const { session, tokens } = await service.createSession(owner.getOwnerTenant(), 'tictactoe', [{ id, displayName: id }], 'live', 'private');
  const socket = connect(`http://127.0.0.1:${port}/tictactoe`, { path: '/socket/io', auth: { token: tokens[id] }, transports: ['websocket'], reconnection: false });
  const client = new Client(socket, id);
  await new Promise<void>((res, rej) => { socket.on('connect', () => res()); socket.on('connect_error', rej); });
  return { client, sessionId: session.id as string };
}

/** The room-code way in (hosted:create, then private:join). Returns the players by the mark they were given. */
async function startPrivate(tag: string) {
  const host = await seat(`${tag}-host`);
  const guest = await seat(`${tag}-guest`);
  host.client.emit('hosted:create', { username: 'Host', playerId: host.client.playerId, sessionId: host.sessionId });
  const created = await host.client.next('private:created');
  guest.client.emit('private:join', { username: 'Guest', playerId: guest.client.playerId, roomCode: created.roomCode, sessionId: guest.sessionId });
  const started = await host.client.next('game:started');
  return { X: host.client, O: guest.client, roomId: started.roomId as string };
}

/** The queue way in (matchmaking:join; the matchmaker pairs them after its short countdown). */
async function startQueued(tag: string) {
  const a = await seat(`${tag}-a`);
  const b = await seat(`${tag}-b`);
  for (const p of [a, b]) p.client.emit('matchmaking:join', { username: p.client.playerId, playerId: p.client.playerId, sessionId: p.sessionId });
  const [sa, sb] = await Promise.all([a.client.next('game:started', 10000), b.client.next('game:started', 10000)]);
  const [first, second] = sa.mark === 'X' ? [a.client, b.client] : [b.client, a.client];
  return { X: first, O: second, roomId: sa.roomId as string };
}

async function endedHook(matchId: string) {
  const t = Date.now();
  for (;;) {
    const hit = hooks.find((h) => h.event === 'game.ended' && h.body.data.matchId === matchId);
    if (hit) return hit.body.data;
    if (Date.now() - t > 5000) throw new Error('no game.ended webhook was sent');
    await new Promise((r) => setTimeout(r, 25));
  }
}

test('a won match (queue): game.ended carries every move, oldest first, with who played what', async () => {
  const { X: host, O: guest, roomId } = await startQueued('win');
  // X plays 0, 1, 2 (top row) and O 3, 4 in between: X wins on the fifth move
  const plays: Array<[Client, number]> = [[host, 0], [guest, 3], [host, 1], [guest, 4], [host, 2]];
  for (const [who, position] of plays) {
    who.emit('game:move', { roomId, position, playerId: who.playerId });
    await new Promise((r) => setTimeout(r, 60));
  }
  const data = await endedHook(roomId);
  assert.equal(data.result.reason, 'victory');
  assert.deepEqual(data.moves, [0, 3, 1, 4, 2]);
  assert.deepEqual(data.snapshot, { board: ['X', 'X', 'X', 'O', 'O', null, null, null, null], turn: 'O' });
  assert.equal(data.rulesVersion, pkg.RULES_VERSION);
  // the moves alone rebuild the snapshot with the shared rules
  let state = pkg.initialState();
  for (const cell of data.moves) state = pkg.applyMove(state, { cell }).state;
  assert.deepEqual(state, data.snapshot);
});

test('a room-code match that ends by resignation still sends the moves played so far', async () => {
  const { X: host, O: guest, roomId } = await startPrivate('resign');
  host.emit('game:move', { roomId, position: 4, playerId: host.playerId });
  await new Promise((r) => setTimeout(r, 80));
  guest.emit('game:resign', { roomId, playerId: guest.playerId });
  const data = await endedHook(roomId);
  assert.equal(data.result.reason, 'resignation');
  assert.deepEqual(data.moves, [4]);
  assert.deepEqual(data.snapshot, { board: [null, null, null, null, 'X', null, null, null, null], turn: 'O' });
});

test('a match with no moves sends an empty list, not a missing field', async () => {
  const { X: host, roomId } = await startPrivate('none');
  host.emit('game:resign', { roomId, playerId: host.playerId });
  const data = await endedHook(roomId);
  assert.deepEqual(data.moves, []);
  assert.deepEqual(data.snapshot, { board: new Array(9).fill(null), turn: 'X' });
});

test('a game that registered nothing adds nothing, and a builder that throws never blocks the report', () => {
  assert.equal(recordForWebhook('connect4', { moveHistory: [{ column: 1 }], gameData: {} }), undefined);
  assert.equal(recordForWebhook('tictactoe', undefined), undefined);
  registerWebhookRecord('zz-broken', () => { throw new Error('boom'); });
  assert.equal(recordForWebhook('zz-broken', { moveHistory: [], gameData: {} }), undefined);
});
