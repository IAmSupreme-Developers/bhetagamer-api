/**
 * The connection behaviour the Katika app relies on, checked against the REAL socket.io server and client (not assumptions about
 * them): the ping acknowledgement, that the reason a token was refused reaches the client, that a refused client can start again
 * with a fresh token, and what socket.io does with a move made while offline.
 */
Object.assign(process.env, { NODE_ENV: 'test' });
process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://127.0.0.1:54321';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-key';
process.env.CONFIG_DB_SESSIONS = 'false';

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { Server } from 'socket.io';
import { io as connect, type Socket as ClientSocket } from 'socket.io-client';

/* eslint-disable @typescript-eslint/no-explicit-any */
let httpServer: http.Server;
let io: Server;
let port = 0;
let service: any;
let secrets: any;
const received: Array<{ playerId: string; event: string }> = [];

before(async () => {
  service = await import('../src/lib/gaas/service');
  secrets = await import('../src/lib/gaas/secrets');
  const auth = await import('../src/lib/socket/session-auth');
  httpServer = http.createServer();
  io = new Server(httpServer, { path: '/socket/io' });
  const ns = io.of('/ludo');
  auth.attachSessionAuth(ns);
  ns.on('connection', (socket) => {
    socket.onAny((event) => received.push({ playerId: (socket.data.session as any).playerId, event }));
  });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  port = (httpServer.address() as AddressInfo).port;
});

const open: ClientSocket[] = [];
after(async () => {
  for (const s of open) s.disconnect();
  await new Promise<void>((resolve) => io.close(() => resolve()));
});

const claims = (playerId: string) => ({ sessionId: 's1', tenantId: 't', game: 'ludo', mode: 'live', matchType: 'hosted', players: [], playerId });
const goodToken = (playerId: string) => jwt.sign(claims(playerId), secrets.GAAS_JWT_SECRET, { expiresIn: 300 });
const expiredToken = (playerId: string) => jwt.sign(claims(playerId), secrets.GAAS_JWT_SECRET, { expiresIn: -60 });

function client(auth: unknown, extra: Record<string, unknown> = {}): ClientSocket {
  const s = connect(`http://127.0.0.1:${port}/ludo`, {
    path: '/socket/io', auth: auth as any, transports: ['websocket'], reconnectionDelay: 40, reconnectionDelayMax: 80, ...extra,
  });
  open.push(s);
  return s;
}
const once = <T = any>(socket: ClientSocket, event: string, ms = 4000) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for "${event}"`)), ms);
    socket.once(event as any, (...args: any[]) => { clearTimeout(timer); resolve(args[0]); });
  });

describe('ping', () => {
  test('a client that asks with net:ping and a timeout gets an answer, and can time the round trip', async () => {
    const c = client({ token: goodToken('ping-1') });
    await once(c, 'connect');
    const started = Date.now();
    const err = await new Promise<Error | null | undefined>((resolve) => c.timeout(2000).emit('net:ping', (e?: Error | null) => resolve(e)));
    assert.ok(!err, 'answered, not timed out');
    assert.ok(Date.now() - started < 1500);
  });

  test('a server that does not answer shows up as a timeout error (what the app counts as a missed ping)', async () => {
    const c = client({ token: goodToken('ping-2') });
    await once(c, 'connect');
    const err = await new Promise<Error | null | undefined>((resolve) => c.timeout(150).emit('some:event:nobody:answers', (e?: Error | null) => resolve(e)));
    assert.ok(err instanceof Error, 'timed out');
  });
});

describe('a refused handshake reaches the client with its reason', () => {
  test('an expired token: connect_error carries data.code = TOKEN_EXPIRED', async () => {
    const c = client({ token: expiredToken('exp-1') });
    const err: any = await once(c, 'connect_error');
    assert.equal(err.data?.code, 'TOKEN_EXPIRED');
    assert.match(err.message, /expired/);
  });

  test('a forged token: TOKEN_INVALID', async () => {
    const c = client({ token: jwt.sign(claims('bad-1'), 'wrong-secret', { expiresIn: 300 }) });
    const err: any = await once(c, 'connect_error');
    assert.equal(err.data?.code, 'TOKEN_INVALID');
  });
});

describe('starting again with a fresh token', () => {
  test('the app\'s way: an auth FUNCTION reads the current token at each attempt, so swapping it and calling connect() works', async () => {
    let token = expiredToken('fresh-1');
    const c = client((cb: (d: object) => void) => cb({ token }), { autoConnect: false });
    c.connect();
    const err: any = await once(c, 'connect_error');
    assert.equal(err.data?.code, 'TOKEN_EXPIRED');
    assert.equal(c.connected, false);

    token = goodToken('fresh-1');   // what katika-server's rejoin hands back
    const connected = once(c, 'connect');
    c.connect();
    await connected;
    assert.equal(c.connected, true, 'connected with the fresh token');
  });

  test('a refused handshake is NOT retried by socket.io on its own (why the app has to do it by hand)', async () => {
    const c = client({ token: expiredToken('noretry-1') }, { reconnection: true, reconnectionAttempts: Infinity });
    await once(c, 'connect_error');
    let again = false;
    c.once('connect_error', () => { again = true; });
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(again, false, 'no second attempt without connect()');
  });
});

describe('dropping and coming back', () => {
  test('with unlimited attempts a dropped connection comes back by itself', async () => {
    const c = client({ token: goodToken('drop-1') }, { reconnection: true, reconnectionAttempts: Infinity });
    await once(c, 'connect');
    const dropped = once(c, 'disconnect');
    c.io.engine.close(); // the network vanishing
    const reason = await dropped;
    assert.ok(reason !== 'io client disconnect' && reason !== 'io server disconnect', `a drop the client retries by itself (was "${reason}")`);
    await once(c, 'connect');
    assert.equal(c.connected, true);
  });

  test('socket.io queues a move made while offline and sends it the moment the socket is back — the reason the app drops sends while disconnected', async () => {
    const c = client({ token: goodToken('queue-1') }, { reconnection: true, reconnectionAttempts: Infinity });
    await once(c, 'connect');
    const dropped = once(c, 'disconnect');
    c.io.engine.close();
    await dropped;
    assert.equal(c.connected, false);
    c.emit('ludo:roll', { roomId: 'r', playerId: 'queue-1' }); // "tapped roll" while the wifi was off
    await once(c, 'connect');
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(
      received.some((m) => m.playerId === 'queue-1' && m.event === 'ludo:roll'),
      'the move was held back and delivered on reconnect — before the app could ask for its seat back with game:reconnect',
    );
  });
});
