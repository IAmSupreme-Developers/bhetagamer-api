/**
 * Two things a tenant needs to deal with a match it did not start itself:
 *  1. `match.started` says HOW the match was started (`origin`), who sent it (`initiatedBy`, socket starts only) and the
 *     group/ticket ids it was built from, so the tenant can tell its own matches from foreign ones.
 *  2. POST /v1/rooms/:roomId/abort stops a running match: players are told, `game.ended` says `cancelled` with the
 *     tenant's reason, the players are freed, and only the owning tenant can do it.
 * Real sockets, the real chess handlers, the real routes and webhook code; only `fetch` is replaced.
 * Then the chess-specific parts: config, the match record, the null move, automatic moves, and nothing fires after an abort.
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
  pkg = await import('@beta-gamer/chess');
  httpServer = http.createServer();
  io = new Server(httpServer, { path: '/socket/io', serverClient: false } as any);
  (await import('../src/lib/games/chess/socket-handlers')).initializeChessGameHandlers(io);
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
  const { session, tokens } = await service.createSession(owner.getOwnerTenant(), 'chess', [{ id, displayName: id }], 'live', matchType, 'live', undefined, undefined, gameRules);
  const socket = connect(`http://127.0.0.1:${port}/chess`, { path: '/socket/io', auth: { token: tokens[id] }, transports: ['websocket'], reconnection: false });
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
  const [first, second] = sa.color === 'white' ? [a.client, b.client] : [b.client, a.client];
  return { X: first, O: second, roomId: sa.roomId as string };
}


const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function bus() {
  const { default: eventbus } = await import('../src/lib/socket/eventbus');
  const { resolveMatchConfig } = await import('../src/lib/games/shared/game-configs');
  const tenantId = owner.getOwnerTenant().id as string;
  const config = resolveMatchConfig('chess' as any, undefined);
  const call = <T>(event: string, extra: Record<string, unknown>) =>
    new Promise<T>((resolve) => (eventbus as any).dispatch(event, { game: 'chess', tenantId, config, ...extra, callback: resolve }));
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


// ── helpers for this file ────────────────────────────────────────────────────
import { NextRequest } from 'next/server';
let abortRoute: any;
const KEY = process.env.GAAS_API_KEY!;
const abort = (roomId: string, body?: unknown, headers: Record<string, string> = { authorization: `Bearer ${KEY}` }) =>
  (async () => {
    abortRoute ??= await import('../src/app/v1/rooms/[roomId]/abort/route');
    return abortRoute.POST(
      new NextRequest(`http://localhost/api/v1/rooms/${roomId}/abort`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }),
      { params: Promise.resolve({ roomId }) },
    ) as Promise<Response>;
  })();
const started = () => hooks.filter((h) => h.event === 'match.started').map((h) => h.body.data ?? h.body);
const ended = () => hooks.filter((h) => h.event === 'game.ended').map((h) => h.body.data ?? h.body);
async function rawBus() {
  const { default: eventbus } = await import('../src/lib/socket/eventbus');
  const { resolveMatchConfig } = await import('../src/lib/games/shared/game-configs');
  const tenantId = owner.getOwnerTenant().id as string;
  const config = resolveMatchConfig('chess' as any, undefined);
  return <T>(event: string, extra: Record<string, unknown>) =>
    new Promise<T>((resolve) => (eventbus as any).dispatch(event, { game: 'chess', tenantId, config, ...extra, callback: resolve }));
}

test('match.started from the public queue: origin "queue", no initiatedBy', async () => {
  hooks.length = 0;
  const live = await startQueued('ab-q');
  await sleep(500);
  const s = started().find((d: any) => d.matchId === live.roomId);
  assert.ok(s, 'match.started was sent');
  assert.equal(s.origin, 'queue');
  assert.equal('initiatedBy' in s, false);
  assert.equal(s.groups.length, 2);
});

test('match.started from the tenant backend (REST): origin "hosted_rest", group ids are the ticket ids', async () => {
  const call = await rawBus();
  const a = await seat('ab-r-a'); const b = await seat('ab-r-b');
  hooks.length = 0;
  const t1 = await call<{ ticketId: string }>('hosted:create_ticket_request', {});
  const t2 = await call<{ ticketId: string }>('hosted:create_ticket_request', {});
  assert.equal(await call('hosted:add_player_request', { ticketId: t1.ticketId, playerId: a.client.playerId }), 'ok');
  assert.equal(await call('hosted:add_player_request', { ticketId: t2.ticketId, playerId: b.client.playerId }), 'ok');
  await call('hosted:promote_ticket_request', { ticketId: t1.ticketId });
  await call('hosted:promote_ticket_request', { ticketId: t2.ticketId });
  await call('hosted:start_match_request', { groupIds: [t1.ticketId, t2.ticketId] });
  const g = await a.client.next('game:started', 8000);
  await sleep(500);
  const s = started().find((d: any) => d.matchId === g.roomId);
  assert.ok(s);
  assert.equal(s.origin, 'hosted_rest');
  assert.equal('initiatedBy' in s, false, 'a REST start comes from the tenant backend; the API key already says who');
  assert.deepEqual(s.groups.map((x: any) => x.groupId).sort(), [t1.ticketId, t2.ticketId].sort());
});

test('abort: the players are told, game.ended says cancelled with the tenant\'s reason, the players are free', async () => {
  const live = await startQueued('ab-1');
  hooks.length = 0;
  (live.X as any).log.length = 0; (live.O as any).log.length = 0;
  const res = await abort(live.roomId, { reason: 'unrecognized_start' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: 'aborted', roomId: live.roomId, game: 'chess', reason: 'unrecognized_start' });
  await sleep(600);
  for (const c of [live.X, live.O] as any[]) {
    const over = c.log.find((m: any) => m.event === 'game:over')?.payload;
    assert.ok(over, `${c.playerId} was told`);
    assert.equal(over.reason, 'cancelled');
    assert.equal(over.abortReason, 'unrecognized_start');
    assert.equal(over.winner, undefined);
  }
  const e = ended().find((d: any) => d.matchId === live.roomId);
  assert.ok(e, 'game.ended was sent');
  assert.equal(e.result.reason, 'cancelled');
  assert.equal(e.result.winner, null);
  assert.deepEqual(e.result.finalState, { abortReason: 'unrecognized_start', abortedBy: 'tenant' });
  // a late move is refused, and both players can be put in a new match
  (live.X as any).log.length = 0;
  live.X.emit('game:move', { roomId: live.roomId, playerId: live.X.playerId, move: 'e4' });
  await sleep(300);
  assert.equal((live.X as any).log.find((m: any) => m.event === 'error')?.payload?.message, 'Game is not in progress');
  const b = await bus();
  assert.ok(await b.submit([live.X.playerId]), 'X is free');
  assert.ok(await b.submit([live.O.playerId]), 'O is free');
});

test('abort: a second abort of the same match is refused with 409; no reason becomes "unspecified"; a long reason is cut', async () => {
  const live = await startQueued('ab-2');
  const res = await abort(live.roomId, { reason: 'x'.repeat(500) });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).reason.length, 200);
  assert.equal((await abort(live.roomId, { reason: 'again' })).status, 409);
  const live2 = await startQueued('ab-3');
  const r2 = await abort(live2.roomId);
  assert.equal(r2.status, 200);
  assert.equal((await r2.json()).reason, 'unspecified');
});

test('abort: a match whose player dropped (paused) can be aborted too', async () => {
  const live = await startQueued('ab-4');
  (live.X as any).socket.disconnect();
  await sleep(400);
  const { gameStateManager } = await import('../src/lib/game-engine-multi/GameStateManager');
  assert.equal(gameStateManager.getRoom(live.roomId)?.state, 'paused');
  assert.equal((await abort(live.roomId, { reason: 'paused_abort' })).status, 200);
  assert.equal(gameStateManager.getRoom(live.roomId)?.state, 'finished');
});

test('abort: no API key, an unknown room and another tenant\'s room all fail, and the other tenant\'s match keeps running', async () => {
  const live = await startQueued('ab-5');
  assert.equal((await abort(live.roomId, {}, {})).status, 401);
  assert.equal((await abort('no-such-room', {})).status, 404);
  const { gameStateManager } = await import('../src/lib/game-engine-multi/GameStateManager');
  const foreign = gameStateManager.createRoom('chess', 2, { id: 'f1', socketId: 'sf1', username: 'F1' } as any);
  gameStateManager.addPlayerToRoom(foreign.id, { id: 'f2', socketId: 'sf2', username: 'F2' } as any);
  foreign.state = 'playing'; (foreign as any).tenantId = 'some-other-tenant';
  assert.equal((await abort(foreign.id, {})).status, 404, 'same answer as an unknown room');
  assert.equal(gameStateManager.getRoom(foreign.id)?.state, 'playing', 'untouched');
  assert.equal(gameStateManager.getRoom(live.roomId)?.state, 'playing', 'our own match was not touched by the failed calls');
  gameStateManager.deleteRoom(foreign.id);
});

test('abort: a game that has not registered an abort answers 400 and the room keeps running', async () => {
  const { gameStateManager } = await import('../src/lib/game-engine-multi/GameStateManager');
  const { session } = await service.createSession(owner.getOwnerTenant(), 'pool', [{ id: 'px', displayName: 'px' }], 'live', 'private');
  const r = gameStateManager.createRoom('pool', 2, { id: 'p1', socketId: 'sp1', username: 'C1' } as any);
  gameStateManager.addPlayerToRoom(r.id, { id: 'p2', socketId: 'sp2', username: 'C2' } as any);
  r.state = 'playing';
  gameStateManager.updateGameState(r.id, { sessionId: session.id });
  const res = await abort(r.id, {});
  assert.equal(res.status, 400);
  assert.equal(gameStateManager.getRoom(r.id)?.state, 'playing');
  gameStateManager.deleteRoom(r.id);
});


// ── chess-specific ─────────────────────────────────────────────────────────────────────────────────────────────
const waitEnded = async (roomId: string) => {
  const t = Date.now();
  for (;;) {
    const d = hooks.find((h) => h.event === 'game.ended' && h.body.data.matchId === roomId)?.body.data;
    if (d || Date.now() - t > 6000) return d;
    await sleep(25);
  }
};
async function nextCount(c: any, event: string, count: number, ms = 5000) {
  const t = Date.now();
  for (;;) {
    const hits = c.log.filter((m: any) => m.event === event);
    if (hits.length >= count) return hits[count - 1].payload;
    if (Date.now() - t > ms) throw new Error(`timed out waiting for ${event} #${count}`);
    await sleep(15);
  }
}
const move = (c: any, roomId: string, san: string) => c.emit('game:move', { roomId, playerId: c.playerId, move: san });

test('defaults: the clock, the AFK numbers and rulesVersion in game:started are the ones chess has always had', async () => {
  const live = await startQueued('cfg0');
  const started = (live.X as any).log.find((m: any) => m.event === 'game:started').payload;
  assert.equal(started.playerTimers[live.X.playerId], 600_000);
  assert.equal(started.afkTimeoutSeconds, 90);
  assert.equal(started.rulesVersion, pkg.RULES_VERSION);
  assert.equal(started.config.maxAutoMoves, 0);
  assert.equal(started.config.afkWarnMs, 60_000);
});

test('a tenant\'s gameRules set the clock, the increment and the AFK limits (bounded), and the increment is added after a move', async () => {
  const live: any = await startQueued('cfg1', { initialMs: 120_000, incrementMs: 3000, afk: { timeoutMs: 40_000, warnMs: 25_000 }, maxAutoMoves: 2 });
  const started = live.X.log.find((m: any) => m.event === 'game:started').payload;
  assert.equal(started.playerTimers[live.X.playerId], 120_000);
  assert.equal(started.afkTimeoutSeconds, 40);
  assert.deepEqual([started.config.afkWarnMs, started.config.afkTimeoutMs, started.config.maxAutoMoves, started.config.incrementMs], [25_000, 40_000, 2, 3000]);
  await sleep(1200);
  move(live.X, live.roomId, 'e4');
  const made = await nextCount(live.O, 'game:move:made', 1);
  const white = made.playerTimers[live.X.playerId];
  assert.ok(white > 120_000 - 1200 + 3000 - 800 && white < 120_000 + 3000, `white's clock ${white}: the time taken came off and 3 s were added`);
  assert.equal(made.playerTimers[live.O.playerId], 120_000, 'black\'s clock has not moved');
});

test('record: game.ended carries every action in order, the setup, the whole game as PGN and the final position', async () => {
  const live: any = await startQueued('rec');
  const order: Array<[any, string]> = [[live.X, 'e4'], [live.O, 'e5'], [live.X, 'Nf3']];
  for (let i = 0; i < order.length; i++) { move(order[i]![0], live.roomId, order[i]![1]); await nextCount(live.O, 'game:move:made', i + 1); }
  live.X.emit('game:resign', { roomId: live.roomId, playerId: live.X.playerId });
  const data = await waitEnded(live.roomId);
  assert.ok(data, 'game.ended was sent');
  assert.deepEqual(data.moves.map((m: any) => m.type), ['move', 'move', 'move', 'resign']);
  assert.deepEqual(data.moves.filter((m: any) => m.type === 'move').map((m: any) => m.move), ['e4', 'e5', 'Nf3']);
  assert.deepEqual(data.moves[3], { type: 'resign', color: 'white' });
  assert.deepEqual(data.setup.players, [live.X.playerId, live.O.playerId]);
  assert.equal(data.setup.config.initialMs, 600_000);
  assert.equal(data.rulesVersion, pkg.RULES_VERSION);
  assert.deepEqual(data.snapshot.moves, ['e4', 'e5', 'Nf3']);
  assert.ok(data.snapshot.pgn.includes('1. e4 e5 2. Nf3'), 'the whole game');
  assert.deepEqual(data.snapshot.result, { winner: 'black', reason: 'resignation' });
  // the server's `pgn` field now holds the whole game too (it used to be only the last move; changed 28 Dec 2026, owner approved)
  assert.ok(data.result.pgn.includes('1. e4 e5 2. Nf3'), 'the whole game in result.pgn');
  assert.ok(!data.result.pgn.includes('[FEN'), 'and no FEN header');
  assert.equal(data.result.winner, live.O.playerId);
  assert.equal(data.result.reason, 'resignation');
  const again = pkg.buildMatchRecord(data.setup, data.moves);
  assert.ok(again.ok);
  assert.deepEqual(again.record.snapshot, data.snapshot);
});

test('record: a draw by agreement and a checkmate are recorded with their results', async () => {
  const live: any = await startQueued('rec2');
  const seq: Array<[any, string]> = [[live.X, 'f3'], [live.O, 'e5'], [live.X, 'g4'], [live.O, 'Qh4#']];
  for (let i = 0; i < seq.length; i++) { move(seq[i]![0], live.roomId, seq[i]![1]); await nextCount(live.X, 'game:move:made', i + 1); }
  const data = await waitEnded(live.roomId);
  assert.ok(data);
  assert.deepEqual(data.snapshot.result, { winner: 'black', reason: 'checkmate' });
  assert.equal(data.result.winner, live.O.playerId);
  assert.equal(data.result.reason, 'checkmate');
  assert.deepEqual(data.moves.map((m: any) => m.type), ['move', 'move', 'move', 'move']);
  const over = live.X.log.find((m: any) => m.event === 'game:over').payload;
  assert.ok(over.pgn.includes('1. f3 e5 2. g4 Qh4#'), 'the players are sent the whole game too');
  assert.equal(data.result.pgn, over.pgn, 'and the webhook carries the same one');
});

const shuffle = ['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1', 'Ng8'];
async function playShuffle(live: any, upTo: number) {
  for (let i = 0; i < upTo; i++) {
    move(i % 2 === 0 ? live.X : live.O, live.roomId, shuffle[i]!);
    await nextCount(live.X, 'game:move:made', i + 1);
  }
}

test('threefold repetition is a draw by default: the third time the starting position comes up the game ends, with the result and the record', async () => {
  const live: any = await startQueued('rep1');
  await playShuffle(live, 7);
  assert.equal(live.X.log.some((m: any) => m.event === 'game:over'), false, 'two occurrences are not a draw');
  move(live.O, live.roomId, 'Ng8');
  const over = await live.X.next('game:over', 5000);
  assert.deepEqual([over.winner, over.reason], [undefined, 'draw']);
  const data = await waitEnded(live.roomId);
  assert.equal(data.result.reason, 'draw');
  assert.equal(data.result.winner, null);
  assert.deepEqual(data.snapshot.result, { winner: null, reason: 'draw' });
  assert.equal(data.moves.length, 8);
  assert.ok(data.result.pgn.includes('4. Ng1 Ng8'), 'and the pgn holds all of it');
});

test('a tenant can turn repetition off: the same eight moves do not end the game', async () => {
  const live: any = await startQueued('rep2', { repetition: false });
  await playShuffle(live, 8);
  await sleep(500);
  assert.equal(live.X.log.some((m: any) => m.event === 'game:over'), false, 'no draw');
  move(live.X, live.roomId, 'e4'); // and the game goes on
  await nextCount(live.O, 'game:move:made', 9);
});

test('a room whose move log does not lead to its position is still playable (read from the FEN alone, as every room used to be)', async () => {
  const live: any = await startQueued('rep3');
  const { gameStateManager } = await import('../src/lib/game-engine-multi/GameStateManager');
  const gd: any = gameStateManager.getRoom(live.roomId)!.gameData;
  gd.actions = [{ type: 'move', move: 'd4', elapsedMs: 1 }]; // the log says one move was played; the position says none
  move(live.X, live.roomId, 'e4');
  const made = await nextCount(live.O, 'game:move:made', 1);
  assert.equal(made.move.san, 'e4');
});

test('the null move is refused (the original handler let a player pass their turn with it)', async () => {
  const live: any = await startQueued('nul');
  live.X.log.length = 0;
  live.X.emit('game:move', { roomId: live.roomId, playerId: live.X.playerId, move: '--' });
  live.X.emit('game:move', { roomId: live.roomId, playerId: live.X.playerId, move: null });
  await sleep(400);
  const errs = live.X.log.filter((m: any) => m.event === 'error').map((m: any) => m.payload.message);
  assert.deepEqual(errs, ['Invalid move', 'Invalid move']);
  assert.equal(live.O.log.some((m: any) => m.event === 'game:move:made'), false, 'nobody was told of a move');
  move(live.X, live.roomId, 'e4'); // still white to move, and the game goes on
  await nextCount(live.O, 'game:move:made', 1);
});

test('resign: a second resign after the game has ended does not report it again', async () => {
  const live: any = await startQueued('res2');
  live.X.emit('game:resign', { roomId: live.roomId, playerId: live.X.playerId });
  await waitEnded(live.roomId);
  hooks.length = 0;
  live.X.emit('game:resign', { roomId: live.roomId, playerId: live.X.playerId });
  live.O.emit('game:resign', { roomId: live.roomId, playerId: live.O.playerId });
  await sleep(600);
  assert.equal(hooks.filter((h) => h.event === 'game.ended' && h.body.data.matchId === live.roomId).length, 0, 'no second game.ended');
});

test('record: an aborted match is recorded up to the stop, with no winner', async () => {
  const live: any = await startQueued('reca');
  move(live.X, live.roomId, 'd4');
  await nextCount(live.O, 'game:move:made', 1);
  assert.equal((await abort(live.roomId, { reason: 'stop_here' })).status, 200);
  const data = await waitEnded(live.roomId);
  assert.deepEqual(data.moves.map((m: any) => m.type), ['move']);
  assert.deepEqual(data.snapshot.moves, ['d4']);
  assert.equal(data.snapshot.result, null);
  assert.equal(data.result.reason, 'cancelled');
  assert.equal(data.result.winner, null);
});

test('abort: no clock or AFK timer fires afterwards, and the match is reported once', async () => {
  const live: any = await startQueued('tmr', { afk: { timeoutMs: 5000, warnMs: 2000 } });
  await sleep(100);
  hooks.length = 0; live.X.log.length = 0; live.O.log.length = 0;
  assert.equal((await abort(live.roomId, { reason: 'timers' })).status, 200);
  await sleep(6500); // longer than the AFK warning (2 s) and timeout (5 s)
  for (const c of [live.X, live.O]) {
    const events = c.log.map((m: any) => m.event);
    assert.equal(events.includes('chess:afk_warning'), false, 'no AFK warning after the stop');
    assert.equal(events.filter((e: string) => e === 'game:over').length, 1);
  }
  assert.equal(hooks.filter((h) => h.event === 'game.ended' && h.body.data.matchId === live.roomId).length, 1);
});

test('abort: a move sent after the stop is refused', async () => {
  const live: any = await startQueued('late');
  assert.equal((await abort(live.roomId, { reason: 'late' })).status, 200);
  await sleep(200);
  live.X.log.length = 0;
  move(live.X, live.roomId, 'e4');
  await sleep(250);
  assert.equal(live.X.log.find((m: any) => m.event === 'error')?.payload?.message, 'Game is not in progress');
});

test('AFK with no automatic moves allowed (the default): the player who sits out the timeout forfeits, and it is recorded', async () => {
  const live: any = await startQueued('afk0', { afk: { timeoutMs: 5000, warnMs: 2000 } });
  const warn = await live.O.next('chess:afk_warning', 4000);
  assert.equal(warn.playerId, live.X.playerId);
  assert.equal(warn.secondsRemaining, 3, 'the warning says how long is left: timeout minus warning');
  const over = await live.O.next('game:over', 6000);
  assert.deepEqual([over.winner, over.reason], [live.O.playerId, 'afk_timeout']);
  const data = await waitEnded(live.roomId);
  assert.deepEqual(data.moves.map((m: any) => m.type), ['afk']);
  assert.deepEqual(data.snapshot.result, { winner: 'black', reason: 'afk_timeout' });
});

test('AFK with automatic moves allowed: the server plays up to maxAutoMoves in a row for a player, then they forfeit', async () => {
  const live: any = await startQueued('afk2', { afk: { timeoutMs: 5000, warnMs: 2000 }, maxAutoMoves: 1 });
  // white sits out: an automatic move for white at 5 s, then black sits out: one for black at 10 s, then white again: forfeit at 15 s
  const over = await live.O.next('game:over', 20000);
  assert.deepEqual([over.winner, over.reason], [live.O.playerId, 'afk_timeout']);
  const made = live.O.log.filter((m: any) => m.event === 'game:move:made').map((m: any) => m.payload);
  assert.equal(made.length, 2, 'one automatic move each, then the forfeit');
  assert.ok(made.every((p: any) => p.auto === true));
  const data = await waitEnded(live.roomId);
  assert.deepEqual(data.moves.map((m: any) => m.type + (m.auto ? ':auto' : '')), ['move:auto', 'move:auto', 'afk']);
  assert.deepEqual(data.snapshot.result, { winner: 'black', reason: 'afk_timeout' });
});

test('AFK: a move of the player\'s own resets the count of automatic moves', async () => {
  const live: any = await startQueued('afk3', { afk: { timeoutMs: 5000, warnMs: 2000 }, maxAutoMoves: 1 });
  await nextCount(live.O, 'game:move:made', 1, 9000); // white sits out: an automatic move at 5 s (white has had 1 in a row)
  move(live.O, live.roomId, 'e5');
  await nextCount(live.X, 'game:move:made', 2);
  move(live.X, live.roomId, 'd4'); // white moves for themselves: the count goes back to 0
  await nextCount(live.O, 'game:move:made', 3);
  move(live.O, live.roomId, 'Nc6');
  await nextCount(live.X, 'game:move:made', 4);
  // white sits out again: with the count reset it is another automatic move, not a forfeit
  const made = await nextCount(live.O, 'game:move:made', 5, 9000);
  assert.equal(made.auto, true);
  assert.equal(live.O.log.some((m: any) => m.event === 'game:over'), false, 'the game goes on');
});
