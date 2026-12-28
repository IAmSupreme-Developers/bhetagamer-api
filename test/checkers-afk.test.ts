/**
 * Checkers's own AFK config: timers and automatic moves a tenant can set with gameRules, defaults unchanged. Real sockets, the real
 * Checkers handlers, the real session and webhook code; only `fetch` is replaced.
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
  pkg = await import('@beta-gamer/checkers');
  httpServer = http.createServer();
  io = new Server(httpServer, { path: '/socket/io', serverClient: false } as any);
  (await import('../src/lib/games/checkers/socket-handlers')).initializeCheckersHandlers(io);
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
  const { session, tokens } = await service.createSession(owner.getOwnerTenant(), 'checkers', [{ id, displayName: id }], 'live', matchType, 'live', undefined, undefined, gameRules);
  const socket = connect(`http://127.0.0.1:${port}/checkers`, { path: '/socket/io', auth: { token: tokens[id] }, transports: ['websocket'], reconnection: false });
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
  const [first, second] = sa.color === 'red' ? [a.client, b.client] : [b.client, a.client];
  return { X: first, O: second, roomId: sa.roomId as string };
}


const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function nextCount(c: any, event: string, count: number, ms = 5000) {
  const t = Date.now();
  for (;;) {
    const hits = c.log.filter((m: any) => m.event === event);
    if (hits.length >= count) return hits[count - 1].payload;
    if (Date.now() - t > ms) throw new Error(`timed out waiting for ${event} #${count}`);
    await sleep(15);
  }
}
const play = (c: any, roomId: string, move: unknown) => c.emit('game:move', { roomId, playerId: c.playerId, move });
const ended = (roomId: string) => hooks.find((h) => h.event === 'game.ended' && h.body.data.matchId === roomId)?.body.data;

test('defaults: the AFK numbers in game:started are the ones Checkers has always had (90 s, warning with 30 s left), no automatic moves', async () => {
  const live = await startQueued('d0');
  const started = (live.X as any).log.find((m: any) => m.event === 'game:started').payload;
  assert.deepEqual([started.afkTimeoutSeconds, started.afkWarnSeconds, started.maxAutoMoves], [90, 30, 0]);
});

test('a tenant\'s gameRules set the AFK timeout, the warning and the automatic moves, cut to the bounds', async () => {
  const live: any = await startQueued('d1', { afk: { timeoutMs: 20_000, warnMs: 5_000 }, maxAutoMoves: 3 });
  const s = live.X.log.find((m: any) => m.event === 'game:started').payload;
  assert.deepEqual([s.afkTimeoutSeconds, s.afkWarnSeconds, s.maxAutoMoves], [20, 15, 3]);
  const low: any = await startQueued('d2', { afk: { timeoutMs: 1, warnMs: 1 }, maxAutoMoves: 99 });
  const l = low.X.log.find((m: any) => m.event === 'game:started').payload;
  assert.deepEqual([l.afkTimeoutSeconds, l.maxAutoMoves], [5, 10], 'cut to the bounds');
  assert.ok(l.afkWarnSeconds < l.afkTimeoutSeconds && l.afkWarnSeconds >= 1);
});

test('AFK with no automatic moves allowed (the default): the player who sits out the timeout forfeits', async () => {
  const live: any = await startQueued('f0', { afk: { timeoutMs: 5000, warnMs: 2000 } });
  const warn = await live.O.next('checkers:afk_warning', 4000);
  assert.equal(warn.playerId, live.X.playerId);
  assert.equal(warn.secondsRemaining, 3);
  const over = await live.O.next('game:over', 6000);
  assert.deepEqual([over.winner, over.reason], [live.O.playerId, 'afk_timeout']);
  assert.equal(live.O.log.some((m: any) => m.event === 'game:move:made'), false, 'no automatic move');
});

test('AFK with automatic moves allowed: up to maxAutoMoves in a row for a player, then they forfeit', async () => {
  const live: any = await startQueued('f1', { afk: { timeoutMs: 5000, warnMs: 2000 }, maxAutoMoves: 1 });
  // X sits out: an automatic move at 5 s; O sits out: one at 10 s; X again: forfeit at 15 s
  const over = await live.O.next('game:over', 20000);
  assert.deepEqual([over.winner, over.reason], [live.O.playerId, 'afk_timeout']);
  const made = live.O.log.filter((m: any) => m.event === 'game:move:made').map((m: any) => m.payload);
  assert.equal(made.length, 2);
  assert.ok(made.every((p: any) => p.auto === true));
  assert.ok(made.every((p: any) => typeof p.move.from === 'number' && typeof p.move.to === 'number'));
});

test('AFK: a move of the player\'s own resets the count of automatic moves', async () => {
  const live: any = await startQueued('f2', { afk: { timeoutMs: 5000, warnMs: 2000 }, maxAutoMoves: 1 });
  const first = await nextCount(live.O, 'game:move:made', 1, 9000); // red sits out: automatic move at 5 s
  assert.equal(first.auto, true);
  const own = (board: any[], color: 'red' | 'black', ply: number) => autoMove(board, color, 0, ply + 7); // any legal move, picked here, not by the server
  play(live.O, live.roomId, own(first.board, 'black', 1)); // black moves for themselves
  const second = await nextCount(live.X, 'game:move:made', 2);
  play(live.X, live.roomId, own(second.board, 'red', 2)); // red moves for themselves: red\'s count goes back to 0
  const third = await nextCount(live.O, 'game:move:made', 3);
  assert.equal(third.auto, undefined);
  play(live.O, live.roomId, own(third.board, 'black', 3));
  await nextCount(live.X, 'game:move:made', 4);
  // red sits out again: with the count reset, another automatic move and not a forfeit
  const made = await nextCount(live.O, 'game:move:made', 5, 9000);
  assert.equal(made.auto, true);
  assert.equal(live.O.log.some((m: any) => m.event === 'game:over'), false, 'the game goes on');
});

// ── the config on its own (no sockets) ───────────────────────────────────────────────────────────────────────
import { resolveCkAfk, CK_AFK_BOUNDS } from '../src/lib/games/checkers/afk';
import { autoMove } from '../src/lib/games/checkers/move';
const DEF = { timeoutSeconds: 90, warnSeconds: 30 };

test('afk config: nothing set gives exactly the old numbers; resolving the effective numbers again changes nothing', () => {
  assert.deepEqual(resolveCkAfk(undefined, undefined, DEF), { timeoutSeconds: 90, warnSeconds: 30, maxAutoMoves: 0 });
  assert.deepEqual(resolveCkAfk(null, null, DEF), { timeoutSeconds: 90, warnSeconds: 30, maxAutoMoves: 0 });
  assert.deepEqual(resolveCkAfk({}, {}, DEF), { timeoutSeconds: 90, warnSeconds: 30, maxAutoMoves: 0 });
});

test('afk config: precedence is gameRules.afk, then the shared afkConfig, then the defaults', () => {
  const shared = { timeoutMs: 40_000, warnMs: 30_000 };
  assert.deepEqual(resolveCkAfk({}, shared, DEF), { timeoutSeconds: 40, warnSeconds: 10, maxAutoMoves: 0 });
  assert.deepEqual(resolveCkAfk({ afk: { timeoutMs: 20_000 } }, shared, DEF), { timeoutSeconds: 20, warnSeconds: 5, maxAutoMoves: 0 }, 'the warning keeps the shared ratio');
  assert.deepEqual(resolveCkAfk({ afk: { timeoutMs: 20_000, warnMs: 5_000 } }, shared, DEF), { timeoutSeconds: 20, warnSeconds: 15, maxAutoMoves: 0 });
});

test('afk config: bounds, junk and the warning always fitting before the timeout', () => {
  const B = CK_AFK_BOUNDS;
  const lo = resolveCkAfk({ afk: { timeoutMs: 1, warnMs: 1 }, maxAutoMoves: -3 }, null, DEF);
  assert.equal(lo.timeoutSeconds, B.minMs / 1000); assert.equal(lo.maxAutoMoves, 0);
  const hi = resolveCkAfk({ afk: { timeoutMs: 1e12, warnMs: 1e12 }, maxAutoMoves: 1e9 }, null, DEF);
  assert.equal(hi.timeoutSeconds, B.maxMs / 1000); assert.equal(hi.maxAutoMoves, B.maxAutoMoves); assert.ok(hi.warnSeconds >= 1);
  for (const junk of [null, undefined, 'x', 7, NaN, Infinity, [], () => 1, { afk: 'no' }, { afk: [] }, { afk: { timeoutMs: 'soon' }, maxAutoMoves: 'many' }]) {
    const r = resolveCkAfk(junk, junk as never, DEF);
    assert.deepEqual(r, { timeoutSeconds: 90, warnSeconds: 30, maxAutoMoves: 0 });
  }
  assert.equal(resolveCkAfk({ afk: { timeoutMs: 'soon' }, maxAutoMoves: 2 }, null, DEF).maxAutoMoves, 2, 'a bad field does not spoil the others');
});

import { initialState, legalMoves, toLegacyMove } from '@beta-gamer/checkers';
test('autoMove: always one of the legal moves (a forced capture stays forced), the same for the same game, none without a legal board', () => {
  const st = initialState();
  const legal = legalMoves(st).map(toLegacyMove).map((m: any) => `${m.from}-${m.to}`);
  for (let ply = 0; ply < 40; ply++) {
    const m = autoMove(st.board, st.turn, st.halfmoveClock, ply)!;
    assert.ok(legal.includes(`${m.from}-${m.to}`));
    assert.deepEqual(m, autoMove(st.board, st.turn, st.halfmoveClock, ply));
  }
  assert.equal(autoMove([] as any, 'red', 0, 1), null, 'a corrupt board gives no move');
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((p) => { const m = autoMove(st.board, st.turn, 0, p)!; return `${m.from}-${m.to}`; }), ['46-37', '46-39', '44-37', '46-37', '46-39', '44-37'], 'frozen values');
});
