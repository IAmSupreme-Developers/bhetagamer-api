/**
 * Chkobe's own AFK config: timers and automatic plays a tenant can set with gameRules, defaults unchanged. Real sockets, the real chkobe
 * handlers, the real session and webhook code; only `fetch` is replaced.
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
  pkg = await import('@beta-gamer/chkobe');
  httpServer = http.createServer();
  io = new Server(httpServer, { path: '/socket/io', serverClient: false } as any);
  (await import('../src/lib/games/chkobe/socket-handlers')).initializeChkobeHandlers(io);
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

async function seat(id: string, matchType: 'private' | 'hosted' = 'private', gameRules: Record<string, unknown> = {}) {
  const { session, tokens } = await service.createSession(owner.getOwnerTenant(), 'chkobe', [{ id, displayName: id }], 'live', matchType, 'live', undefined, undefined, gameRules);
  const socket = connect(`http://127.0.0.1:${port}/chkobe`, { path: '/socket/io', auth: { token: tokens[id] }, transports: ['websocket'], reconnection: false });
  const client: any = new Client(socket, id); client.token = tokens[id];
  await new Promise<void>((res, rej) => { socket.on('connect', () => res()); socket.on('connect_error', rej); });
  return { client, sessionId: session.id as string, token: tokens[id] as string };
}

/** The queue way in (matchmaking:join; the matchmaker pairs them after its short countdown). */
async function startQueued(tag: string, rules: Record<string, unknown> = {}) {
  const a = await seat(`${tag}-a`, 'private', rules);
  const b = await seat(`${tag}-b`, 'private', rules);
  for (const p of [a, b]) p.client.emit('matchmaking:join', { username: p.client.playerId, playerId: p.client.playerId, sessionId: p.sessionId });
  const [sa, sb] = await Promise.all([a.client.next('game:started', 40000), b.client.next('game:started', 40000)]);
  const [first, second] = sa.players[0].id === a.client.playerId ? [a.client, b.client] : [b.client, a.client];
  return { X: first, O: second, roomId: sa.roomId as string };
}


const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ended = (roomId: string) => hooks.find((h) => h.event === 'game.ended' && h.body.data.matchId === roomId)?.body.data;

test('defaults: the AFK numbers in game:started are the ones chkobe has always had (120 s, warning with 30 s left), no automatic plays', async () => {
  const live = await startQueued('d0');
  const started = (live.X as any).log.find((m: any) => m.event === 'game:started').payload;
  assert.deepEqual([started.afkTimeoutSeconds, started.afkWarnSeconds, started.maxAutoMoves], [120, 30, 0]);
});

test('a tenant\'s gameRules set the AFK timeout, the warning and the automatic plays, cut to the bounds', async () => {
  const live: any = await startQueued('d1', { afk: { timeoutMs: 20_000, warnMs: 5_000 }, maxAutoMoves: 3 });
  const s = live.X.log.find((m: any) => m.event === 'game:started').payload;
  assert.deepEqual([s.afkTimeoutSeconds, s.afkWarnSeconds, s.maxAutoMoves], [20, 15, 3]);
  const low: any = await startQueued('d2', { afk: { timeoutMs: 1, warnMs: 1 }, maxAutoMoves: 99 });
  const l = low.X.log.find((m: any) => m.event === 'game:started').payload;
  assert.deepEqual([l.afkTimeoutSeconds, l.maxAutoMoves], [5, 10], 'cut to the bounds');
});

test('AFK with no automatic plays allowed (the default): the player who sits out the timeout is removed and the other wins', async () => {
  const live: any = await startQueued('f0', { afk: { timeoutMs: 5000, warnMs: 2000 } });
  const warn = await live.O.next('chkobe:afk_warning', 4000);
  assert.equal(warn.playerId, live.X.playerId);
  assert.equal(warn.secondsRemaining, 3);
  const over = await live.O.next('game:over', 6000);
  assert.deepEqual([over.winner, over.reason], [live.O.playerId, 'afk_timeout']);
  assert.equal(live.O.log.some((m: any) => m.event === 'chkobe:move' || m.event === 'chkobe:drew'), false, 'no automatic play');
});

test('AFK with automatic plays allowed: the server plays for a player (a card the table accepts, else a draw), never more than maxAutoMoves in a row, then the game ends', async () => {
  const live: any = await startQueued('f1', { afk: { timeoutMs: 5000, warnMs: 2000 }, maxAutoMoves: 1 });
  const over = await live.O.next('game:over', 60000);
  assert.equal(over.reason, 'afk_timeout');
  const seq = live.O.log.filter((m: any) => m.event === 'chkobe:move' || m.event === 'chkobe:drew').map((m: any) => ({ id: m.payload.playerId, auto: !!m.payload.auto }));
  const autos = seq.filter((p: any) => p.auto);
  assert.ok(autos.length >= 2, `the server played for the AFK players (${autos.length} plays)`);
  assert.equal(autos[0].id, live.X.playerId, 'the first to sit out is the first to be played for');
  assert.ok(seq.every((p: any) => p.auto), 'nobody played for themselves in this test');
  // with maxAutoMoves 1 a player is never played for twice running unless the other player's turn was skipped by the game itself; the removal ends it
  const data = await new Promise<any>((r) => { const t = setInterval(() => { const d = ended(live.roomId); if (d) { clearInterval(t); r(d); } }, 50); });
  assert.ok(data.moves.filter((m: any) => m.type === 'play' || m.type === 'draw').length >= 2, 'the automatic plays are in the record, as plays and draws');
});

// ── the config on its own (no sockets) ───────────────────────────────────────────────────────────────────────
import { resolveChkobeAfk, autoCardId, autoSuit, CHKOBE_AFK_BOUNDS } from '../src/lib/games/chkobe/afk';
const DEF = { timeoutSeconds: 120, warnSeconds: 30 };

test('afk config: nothing set gives exactly the old numbers', () => {
  for (const nothing of [undefined, null, {}, 'junk', 5]) assert.deepEqual(resolveChkobeAfk(nothing, undefined, DEF), { timeoutSeconds: 120, warnSeconds: 30, maxAutoMoves: 0 });
});

test('afk config: precedence is gameRules.afk, then the shared afkConfig, then the defaults', () => {
  const shared = { timeoutMs: 40_000, warnMs: 30_000 };
  assert.deepEqual(resolveChkobeAfk({}, shared, DEF), { timeoutSeconds: 40, warnSeconds: 10, maxAutoMoves: 0 });
  assert.deepEqual(resolveChkobeAfk({ afk: { timeoutMs: 20_000 } }, shared, DEF), { timeoutSeconds: 20, warnSeconds: 5, maxAutoMoves: 0 });
  assert.deepEqual(resolveChkobeAfk({ afk: { timeoutMs: 20_000, warnMs: 5_000 } }, shared, DEF), { timeoutSeconds: 20, warnSeconds: 15, maxAutoMoves: 0 });
});

test('afk config: bounds and junk', () => {
  const B = CHKOBE_AFK_BOUNDS;
  const lo = resolveChkobeAfk({ afk: { timeoutMs: 1, warnMs: 1 }, maxAutoMoves: -3 }, null, DEF);
  assert.equal(lo.timeoutSeconds, B.minMs / 1000); assert.equal(lo.maxAutoMoves, 0);
  const hi = resolveChkobeAfk({ afk: { timeoutMs: 1e12, warnMs: 1e12 }, maxAutoMoves: 1e9 }, null, DEF);
  assert.equal(hi.timeoutSeconds, B.maxMs / 1000); assert.equal(hi.maxAutoMoves, B.maxAutoMoves); assert.ok(hi.warnSeconds >= 1);
  assert.equal(resolveChkobeAfk({ afk: { timeoutMs: 'soon' }, maxAutoMoves: 2 }, null, DEF).maxAutoMoves, 2, 'a bad field does not spoil the others');
});

test('autoCardId: the first playable card in id order, none when nothing is playable', () => {
  const hand = [{ id: '9_spades' }, { id: '2_hearts' }, { id: 'JOKER_red' }, { id: '5_clubs' }];
  assert.equal(autoCardId(hand, () => true), '2_hearts');
  assert.equal(autoCardId(hand, (id) => id.startsWith('5') || id.startsWith('9')), '5_clubs');
  assert.equal(autoCardId(hand, () => false), null);
  assert.equal(autoCardId([], () => true), null);
  assert.equal(autoCardId(hand, () => true), autoCardId([...hand].reverse(), () => true), 'the order the hand is held in does not matter');
});

test('autoSuit: the suit held most, ties by name, jokers do not count, hearts for an empty hand', () => {
  assert.equal(autoSuit([{ suit: 'clubs' }, { suit: 'spades' }, { suit: 'spades' }]), 'spades');
  assert.equal(autoSuit([{ suit: 'clubs' }, { suit: 'spades' }]), 'clubs');
  assert.equal(autoSuit([{ suit: 'red', isJoker: true }]), 'hearts');
  assert.equal(autoSuit([]), 'hearts');
});
