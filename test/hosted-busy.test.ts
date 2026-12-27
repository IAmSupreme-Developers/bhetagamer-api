/**
 * Hosted matchmaking only builds groups from players who are connected AND free: not seated in an unfinished room (the
 * reconnect window included), not in the public queue, not already in a hosted group on their current socket.
 * Real sockets and the real tic-tac-toe handlers; the REST-side calls go through the same event bus the routes use.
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
  const client: any = new Client(socket, id); client.token = tokens[id];
  await new Promise<void>((res, rej) => { socket.on('connect', () => res()); socket.on('connect_error', rej); });
  return { client, sessionId: session.id as string, token: tokens[id] as string };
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


const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function bus() {
  const { default: eventbus } = await import('../src/lib/socket/eventbus');
  const { resolveMatchConfig } = await import('../src/lib/games/shared/game-configs');
  const tenantId = owner.getOwnerTenant().id as string;
  const config = resolveMatchConfig('tictactoe' as any, undefined);
  const call = <T>(event: string, extra: Record<string, unknown>) =>
    new Promise<T>((resolve) => (eventbus as any).dispatch(event, { game: 'tictactoe', tenantId, config, ...extra, callback: resolve }));
  return {
    submit: (playerIds: string[]) => call<{ groupId: string; playerCount: number } | null>('hosted:submit_group_request', { playerIds }),
    createTicket: () => call<{ ticketId: string }>('hosted:create_ticket_request', {}),
    addPlayer: (ticketId: string, playerId: string) => call<string>('hosted:add_player_request', { ticketId, playerId }),
  };
}
const socketSubmit = async (c: any, ids: string[]) => {
  c.client.log.length = 0;
  c.client.emit('hosted:submit_group', { playerIds: ids });
  await sleep(250);
  return { ok: c.client.log.some((m: any) => m.event === 'hosted:group_submitted'), code: c.client.log.find((m: any) => m.event === 'error')?.payload?.code };
};

test('free players (connected, idle) can still be grouped: the normal hosted flow is unchanged', async () => {
  const b = await bus();
  const a = await seat('free-a');
  const r = await b.submit([a.client.playerId]);
  assert.ok(r && r.playerCount === 1);
});

test('a player in a running match cannot be grouped, over REST or over the socket', async () => {
  const b = await bus();
  const live = await startQueued('busy1');
  const c = await seat('busy1-c');
  assert.equal(await b.submit([live.X.playerId]), null);
  assert.equal(await b.submit([live.O.playerId]), null);
  const viaSocket = await socketSubmit(c, [live.X.playerId]);
  assert.deepEqual(viaSocket, { ok: false, code: 'INVALID_GROUP' });
});

test('the reconnect window is closed: a player back on a new socket, before game:reconnect, is still busy', async () => {
  const b = await bus();
  const live = await startQueued('busy2');
  const X: any = live.X;
  X.socket.disconnect();
  await sleep(400);
  assert.equal(await b.submit([X.playerId]), null, 'dropped socket: not connected');
  const sock = connect(`http://127.0.0.1:${port}/tictactoe`, { path: '/socket/io', auth: { token: X.token }, transports: ['websocket'], reconnection: false });
  const X2 = new Client(sock, X.playerId);
  await new Promise<void>((res, rej) => { sock.on('connect', () => res()); sock.on('connect_error', rej); });
  await sleep(200);
  assert.equal(await b.submit([X.playerId]), null, 'back on a new socket but the seat is not reclaimed yet: busy');
  X2.emit('game:reconnect', { playerId: X.playerId });
  await X2.next('game:reconnected');
  assert.equal(await b.submit([X.playerId]), null, 'seat reclaimed, match running: still busy');
});

test('a finished match frees its players', async () => {
  const b = await bus();
  const live = await startQueued('busy3');
  live.X.emit('game:resign', { roomId: live.roomId, playerId: live.X.playerId });
  await sleep(500);
  const r = await b.submit([live.X.playerId]);
  assert.ok(r && r.playerCount === 1, 'a player whose match is over can be grouped again');
});

test('a player waiting in the public queue cannot be grouped; dropping out of it frees them', async () => {
  const b = await bus();
  const q: any = await seat('busy4'); q.token = q.client.token;
  q.client.emit('matchmaking:join', { username: q.client.playerId, playerId: q.client.playerId, sessionId: q.sessionId });
  await sleep(300);
  assert.equal(await b.submit([q.client.playerId]), null);
  // once grouped, matchmaking:leave is refused by design, so drop the socket (the queue lets go of a dropped player)
  q.client.socket.disconnect();
  await sleep(400);
  const sock = connect(`http://127.0.0.1:${port}/tictactoe`, { path: '/socket/io', auth: { token: q.token }, transports: ['websocket'], reconnection: false });
  new Client(sock, q.client.playerId);
  await new Promise<void>((res, rej) => { sock.on('connect', () => res()); sock.on('connect_error', rej); });
  await sleep(200);
  assert.ok(await b.submit([q.client.playerId]), 'no entry from the queue is left behind');
});

test('a player already in a pooled hosted group cannot be submitted again, but a new socket is not stuck behind a stale entry', async () => {
  const b = await bus();
  const p: any = await seat('busy5'); p.token = p.client.token;
  const first = await b.submit([p.client.playerId]);
  assert.ok(first);
  assert.equal(await b.submit([p.client.playerId]), null, 'already pooled on this socket');
  p.client.socket.disconnect();
  await sleep(400);
  const sock = connect(`http://127.0.0.1:${port}/tictactoe`, { path: '/socket/io', auth: { token: p.token }, transports: ['websocket'], reconnection: false });
  new Client(sock, p.client.playerId);
  await new Promise<void>((res, rej) => { sock.on('connect', () => res()); sock.on('connect_error', rej); });
  await sleep(200);
  const again = await b.submit([p.client.playerId]);
  assert.ok(again, 'the entry from the old socket does not lock them out');
});

test('tickets: adding the same player twice to ONE ticket is fine, a second ticket says busy, a free player is added', async () => {
  const b = await bus();
  const a = await seat('busy6-a'); const c = await seat('busy6-c');
  const t1 = (await b.createTicket()).ticketId;
  assert.equal(await b.addPlayer(t1, a.client.playerId), 'ok');
  // a second add to the SAME ticket is never 'busy' (tic-tac-toe's tickets hold one player, so a full ticket answers 'full')
  assert.notEqual(await b.addPlayer(t1, a.client.playerId), 'busy');
  const t2 = (await b.createTicket()).ticketId;
  assert.equal(await b.addPlayer(t2, a.client.playerId), 'busy');
  assert.equal(await b.addPlayer(t2, c.client.playerId), 'ok');
  const t3 = (await b.createTicket()).ticketId;
  assert.equal(await b.addPlayer(t3, 'nobody-here'), 'not_connected');
  const m = await live2();
  assert.equal(await b.addPlayer(t3, m.X.playerId), 'busy', 'a player in a running match cannot be added to a ticket');
});
async function live2() { return startQueued('busy6-m'); }
