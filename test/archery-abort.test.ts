/**
 * Two things a tenant needs to deal with a match it did not start itself:
 *  1. `match.started` says HOW the match was started (`origin`), who sent it (`initiatedBy`, socket starts only) and the
 *     group/ticket ids it was built from, so the tenant can tell its own matches from foreign ones.
 *  2. POST /v1/rooms/:roomId/abort stops a running match: players are told, `game.ended` says `cancelled` with the
 *     tenant's reason, the players are freed, and only the owning tenant can do it.
 * Real sockets, the real archery handlers, the real routes and webhook code; only `fetch` is replaced.
 * Then the archery-specific parts: the match record in `game.ended`, rulesVersion, and nothing fires after an abort.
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
  pkg = await import('@beta-gamer/archery');
  httpServer = http.createServer();
  io = new Server(httpServer, { path: '/socket/io', serverClient: false } as any);
  (await import('../src/lib/games/archery/socket-handlers')).initializeArcheryHandlers(io);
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

const FAST = { minPauseMs: 0, readyTimeoutMs: 1000, shotClockMs: 3000, ends: 2 };
async function seat(id: string, matchType: 'private' | 'hosted' = 'private', gameRules: Record<string, unknown> = {}) {
  const { session, tokens } = await service.createSession(owner.getOwnerTenant(), 'archery', [{ id, displayName: id }], 'live', matchType, 'live', undefined, undefined, gameRules);
  const socket = connect(`http://127.0.0.1:${port}/archery`, { path: '/socket/io', auth: { token: tokens[id] }, transports: ['websocket'], reconnection: false });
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
  const [first, second] = sa.state.players[sa.state.turn] === a.client.playerId ? [a.client, b.client] : [b.client, a.client];
  return { X: first, O: second, roomId: sa.roomId as string };
}


const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function bus() {
  const { default: eventbus } = await import('../src/lib/socket/eventbus');
  const { resolveMatchConfig } = await import('../src/lib/games/shared/game-configs');
  const tenantId = owner.getOwnerTenant().id as string;
  const config = resolveMatchConfig('archery' as any, undefined);
  const call = <T>(event: string, extra: Record<string, unknown>) =>
    new Promise<T>((resolve) => (eventbus as any).dispatch(event, { game: 'archery', tenantId, config, ...extra, callback: resolve }));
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
  const config = resolveMatchConfig('archery' as any, undefined);
  return <T>(event: string, extra: Record<string, unknown>) =>
    new Promise<T>((resolve) => (eventbus as any).dispatch(event, { game: 'archery', tenantId, config, ...extra, callback: resolve }));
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

test('match.started from a player over the socket: origin "hosted_socket" and initiatedBy is that player', async () => {
  const a = await seat('ab-s-a'); const b = await seat('ab-s-b'); const c = await seat('ab-s-c');
  hooks.length = 0;
  const ids: string[] = [];
  for (const p of [a, b]) {
    c.client.log.length = 0;
    c.client.emit('hosted:submit_group', { playerIds: [p.client.playerId] });
    ids.push((await c.client.next('hosted:group_submitted')).groupId);
  }
  c.client.emit('hosted:start_match', { groupIds: ids });
  const g = await a.client.next('game:started', 8000);
  await sleep(500);
  const s = started().find((d: any) => d.matchId === g.roomId);
  assert.ok(s);
  assert.equal(s.origin, 'hosted_socket');
  assert.deepEqual(s.initiatedBy, { playerId: c.client.playerId, sessionId: c.sessionId }, 'the third player, who is not in the match');
  assert.deepEqual(s.groups.map((x: any) => x.groupId).sort(), [...ids].sort());
});

test('abort: the players are told, game.ended says cancelled with the tenant\'s reason, the players are free', async () => {
  const live = await startQueued('ab-1');
  hooks.length = 0;
  (live.X as any).log.length = 0; (live.O as any).log.length = 0;
  const res = await abort(live.roomId, { reason: 'unrecognized_start' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: 'aborted', roomId: live.roomId, game: 'archery', reason: 'unrecognized_start' });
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
  live.X.emit('archery:ready', { roomId: live.roomId, playerId: live.X.playerId });
  await sleep(300);
  assert.equal((live.X as any).log.find((m: any) => m.event === 'error')?.payload?.message, 'Game not in progress');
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
  const foreign = gameStateManager.createRoom('archery', 2, { id: 'f1', socketId: 'sf1', username: 'F1' } as any);
  gameStateManager.addPlayerToRoom(foreign.id, { id: 'f2', socketId: 'sf2', username: 'F2' } as any);
  foreign.state = 'playing'; (foreign as any).tenantId = 'some-other-tenant';
  assert.equal((await abort(foreign.id, {})).status, 404, 'same answer as an unknown room');
  assert.equal(gameStateManager.getRoom(foreign.id)?.state, 'playing', 'untouched');
  assert.equal(gameStateManager.getRoom(live.roomId)?.state, 'playing', 'our own match was not touched by the failed calls');
  gameStateManager.deleteRoom(foreign.id);
});

test('abort: a game that has not registered an abort answers 400 and the room keeps running', async () => {
  const { gameStateManager } = await import('../src/lib/game-engine-multi/GameStateManager');
  const { session } = await service.createSession(owner.getOwnerTenant(), 'chess', [{ id: 'cx', displayName: 'cx' }], 'live', 'private');
  const r = gameStateManager.createRoom('chess', 2, { id: 'c1', socketId: 'sc1', username: 'C1' } as any);
  gameStateManager.addPlayerToRoom(r.id, { id: 'c2', socketId: 'sc2', username: 'C2' } as any);
  r.state = 'playing';
  gameStateManager.updateGameState(r.id, { sessionId: session.id });
  const res = await abort(r.id, {});
  assert.equal(res.status, 400);
  assert.equal(gameStateManager.getRoom(r.id)?.state, 'playing');
  gameStateManager.deleteRoom(r.id);
});

test('hosted-type sessions (what Katika creates) behave the same: socket start is labelled, and the match can be aborted', async () => {
  const a = await seat('ab-h-a', 'hosted'); const b = await seat('ab-h-b', 'hosted'); const c = await seat('ab-h-c', 'hosted');
  hooks.length = 0;
  const ids: string[] = [];
  for (const p of [a, b]) {
    c.client.log.length = 0;
    c.client.emit('hosted:submit_group', { playerIds: [p.client.playerId] });
    ids.push((await c.client.next('hosted:group_submitted')).groupId);
  }
  c.client.emit('hosted:start_match', { groupIds: ids });
  const g = await a.client.next('game:started', 8000);
  await sleep(500);
  const s = started().find((d: any) => d.matchId === g.roomId);
  assert.ok(s);
  assert.equal(s.origin, 'hosted_socket');
  assert.equal(s.initiatedBy.playerId, c.client.playerId);
  assert.equal((await abort(g.roomId, { reason: 'hosted_check' })).status, 200);
  await sleep(500);
  assert.equal(ended().find((d: any) => d.matchId === g.roomId)?.result.reason, 'cancelled');
});


// ── archery-specific: the record, rulesVersion, and nothing fires after an abort ───────────────────────────────
import { suggestedAim, swayAt, findBow } from '@beta-gamer/archery';

const shotFor = (state: any) => {
  const aim = suggestedAim(state.scene, 'compound', 'aluminium', 1)!;
  const sw = swayAt(state.scene, state.turn, findBow('compound')!, 1, 100);
  return { bowId: 'compound', arrowId: 'aluminium', yawDeg: aim.yawDeg - sw.yawDeg, pitchDeg: aim.pitchDeg - sw.pitchDeg, draw: 1, holdMs: 100 };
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
const waitEnded = async (roomId: string) => {
  const t = Date.now();
  for (;;) {
    const d = hooks.find((h) => h.event === 'game.ended' && h.body.data.matchId === roomId)?.body.data;
    if (d || Date.now() - t > 6000) return d;
    await sleep(25);
  }
};

test('rulesVersion is in game:started and in the reconnect view', async () => {
  const live = await startQueued('rv');
  const started = (live.X as any).log.find((m: any) => m.event === 'game:started').payload;
  assert.equal(started.rulesVersion, pkg.RULES_VERSION);
  (live.X as any).log.length = 0;
  live.X.emit('game:reconnect', { playerId: live.X.playerId });
  const back = await live.X.next('game:reconnected');
  assert.equal(back.rulesVersion, pkg.RULES_VERSION);
});

test('record: game.ended carries every action in order, the setup, and a final state the package rebuilds from them', async () => {
  const live: any = await startQueued('rec', FAST);
  const byId = new Map<string, any>([[live.X.playerId, live.X], [live.O.playerId, live.O]]);
  let state: any = live.X.log.find((m: any) => m.event === 'game:started').payload.state;
  const sent: any[] = [];
  for (let i = 0; i < 2; i++) {
    const pid = state.players[state.turn] as string;
    const c = byId.get(pid)!;
    const seenU = c.log.filter((m: any) => m.event === 'archery:update').length;
    c.emit('archery:ready', { roomId: live.roomId, playerId: pid });
    state = (await nextCount(c, 'archery:update', seenU + 1)).state;
    const input = shotFor(state);
    c.emit('archery:shoot', { roomId: live.roomId, playerId: pid, ...input });
    state = (await nextCount(c, 'archery:update', seenU + 2)).state;
    sent.push({ pid, input });
  }
  assert.equal(state.history.length, 2);
  live.X.emit('game:resign', { roomId: live.roomId, playerId: live.X.playerId });
  const data = await waitEnded(live.roomId);
  assert.ok(data, 'game.ended was sent');
  assert.deepEqual(data.moves.map((m: any) => m.type), ['ready', 'shot', 'ready', 'shot', 'leave']);
  assert.deepEqual(data.moves.filter((m: any) => m.type === 'shot').map((m: any) => m.input), sent.map((x) => x.input));
  assert.deepEqual(data.moves.filter((m: any) => m.type === 'shot').map((m: any) => m.playerId), sent.map((x) => x.pid));
  assert.equal(data.moves[4].playerId, live.X.playerId, 'the resigner left');
  assert.equal(data.setup.players.length, 2);
  assert.equal(data.rulesVersion, pkg.RULES_VERSION);
  assert.equal(data.snapshot.winner, live.O.playerId);
  assert.equal(data.snapshot.endReason, 'forfeit');
  // the room itself holds the finished match too (what a reconnecting client or the fallback record would read)
  const { gameStateManager } = await import('../src/lib/game-engine-multi/GameStateManager');
  const held = (gameStateManager.getRoom(live.roomId)?.gameData as any)?.match;
  assert.equal(held?.phase, 'resolved');
  assert.equal(held?.winner, live.O.playerId);
  for (const h of data.snapshot.history) assert.deepEqual(h.result.path, [], 'flight paths are not sent');
  const again = pkg.buildMatchRecord(data.setup, data.moves);
  assert.ok(again.ok, again.reason);
  assert.deepEqual(again.record.snapshot, data.snapshot);
  // what each player saw as the shot results is what was recorded
  const seenShots = state.history.map((h: any) => ({ end: h.end, player: h.player, points: h.result.points, outcome: h.result.outcome }));
  assert.deepEqual(data.snapshot.history.map((h: any) => ({ end: h.end, player: h.player, points: h.result.points, outcome: h.result.outcome })), seenShots);
});

test('record: a match with no actions sends an empty list and the opening state', async () => {
  const live = await startQueued('rec0');
  live.X.emit('game:resign', { roomId: live.roomId, playerId: live.X.playerId });
  const data = await waitEnded(live.roomId);
  assert.deepEqual(data.moves, [{ type: 'leave', playerId: live.X.playerId }]);
  assert.equal(data.snapshot.history.length, 0);
  assert.equal(data.snapshot.winner, live.O.playerId);
});

test('record: an aborted match is recorded up to the stop, with no winner', async () => {
  const live: any = await startQueued('reca', FAST);
  const pid = live.X.log.find((m: any) => m.event === 'game:started').payload.state.players[0] as string;
  const c: any = pid === live.X.playerId ? live.X : live.O;
  c.emit('archery:ready', { roomId: live.roomId, playerId: pid });
  await nextCount(c, 'archery:update', 1);
  assert.equal((await abort(live.roomId, { reason: 'stop_here' })).status, 200);
  const data = await waitEnded(live.roomId);
  assert.deepEqual(data.moves.map((m: any) => m.type), ['ready']);
  assert.equal(data.snapshot.phase, 'aiming');
  assert.equal(data.snapshot.winner, null);
  assert.equal(data.result.reason, 'cancelled');
});

test('abort: no timer fires afterwards (no auto-ready, no auto-shot), and the match is reported once', async () => {
  const live: any = await startQueued('tmr', FAST);
  await sleep(100);
  hooks.length = 0; live.X.log.length = 0; live.O.log.length = 0;
  assert.equal((await abort(live.roomId, { reason: 'timers' })).status, 200);
  await sleep(4500); // longer than the ready timeout (1 s) and the shot clock (3 s)
  for (const c of [live.X, live.O]) {
    const events = c.log.map((m: any) => m.event);
    assert.equal(events.includes('archery:update'), false, 'the room did nothing after the abort');
    assert.equal(events.filter((e: string) => e === 'game:over').length, 1);
  }
  assert.equal(hooks.filter((h) => h.event === 'game.ended' && h.body.data.matchId === live.roomId).length, 1);
});

test('abort: a ready or shot sent after the stop is refused', async () => {
  const live: any = await startQueued('late', FAST);
  assert.equal((await abort(live.roomId, { reason: 'late' })).status, 200);
  await sleep(200);
  live.X.log.length = 0;
  live.X.emit('archery:shoot', { roomId: live.roomId, playerId: live.X.playerId, bowId: 'compound', arrowId: 'aluminium', yawDeg: 0, pitchDeg: 1, draw: 1, holdMs: 100 });
  await sleep(250);
  assert.equal(live.X.log.find((m: any) => m.event === 'error')?.payload?.message, 'Game not in progress');
  assert.equal(live.X.log.some((m: any) => m.event === 'archery:update'), false);
});
