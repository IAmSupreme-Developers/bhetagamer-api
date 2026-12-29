/**
 * Two things a tenant needs to deal with a match it did not start itself:
 *  1. `match.started` says HOW the match was started (`origin`), who sent it (`initiatedBy`, socket starts only) and the
 *     group/ticket ids it was built from, so the tenant can tell its own matches from foreign ones.
 *  2. POST /v1/rooms/:roomId/abort stops a running match: players are told, `game.ended` says `cancelled` with the
 *     tenant's reason, the players are freed, and only the owning tenant can do it.
 * Real sockets, the real chkobe handlers, the real routes and webhook code; only `fetch` is replaced.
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

async function seat(id: string, matchType: 'private' | 'hosted' = 'private') {
  const { session, tokens } = await service.createSession(owner.getOwnerTenant(), 'chkobe', [{ id, displayName: id }], 'live', matchType);
  const socket = connect(`http://127.0.0.1:${port}/chkobe`, { path: '/socket/io', auth: { token: tokens[id] }, transports: ['websocket'], reconnection: false });
  const client: any = new Client(socket, id); client.token = tokens[id];
  await new Promise<void>((res, rej) => { socket.on('connect', () => res()); socket.on('connect_error', rej); });
  return { client, sessionId: session.id as string, token: tokens[id] as string };
}

/** The queue way in (matchmaking:join; the matchmaker pairs them after its short countdown). */
async function startQueued(tag: string) {
  const a = await seat(`${tag}-a`);
  const b = await seat(`${tag}-b`);
  for (const p of [a, b]) p.client.emit('matchmaking:join', { username: p.client.playerId, playerId: p.client.playerId, sessionId: p.sessionId });
  const [sa, sb] = await Promise.all([a.client.next('game:started', 40000), b.client.next('game:started', 40000)]);
  const [first, second] = sa.players[0].id === a.client.playerId ? [a.client, b.client] : [b.client, a.client];
  return { X: first, O: second, roomId: sa.roomId as string };
}


const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function bus() {
  const { default: eventbus } = await import('../src/lib/socket/eventbus');
  const { resolveMatchConfig } = await import('../src/lib/games/shared/game-configs');
  const tenantId = owner.getOwnerTenant().id as string;
  const config = resolveMatchConfig('chkobe' as any, undefined);
  const call = <T>(event: string, extra: Record<string, unknown>) =>
    new Promise<T>((resolve) => (eventbus as any).dispatch(event, { game: 'chkobe', tenantId, config, ...extra, callback: resolve }));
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
  const config = resolveMatchConfig('chkobe' as any, undefined);
  return <T>(event: string, extra: Record<string, unknown>) =>
    new Promise<T>((resolve) => (eventbus as any).dispatch(event, { game: 'chkobe', tenantId, config, ...extra, callback: resolve }));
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
  assert.deepEqual(await res.json(), { status: 'aborted', roomId: live.roomId, game: 'chkobe', reason: 'unrecognized_start' });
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
  live.X.emit('chkobe:draw', { roomId: live.roomId, playerId: live.X.playerId, cardId: 'x' });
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
  const foreign = gameStateManager.createRoom('chkobe', 2, { id: 'f1', socketId: 'sf1', username: 'F1' } as any);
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

// ── chkobe-specific: the match record from a real played sequence, and no hidden card in it ────────────────────
const stripHand = (t: any) => JSON.parse(JSON.stringify({ ...t, players: t.players.map(({ hand, ...p }: any) => p) }));

async function playReal(live: any, steps: number) {
  const byId = new Map<string, any>([[live.X.playerId, live.X], [live.O.playerId, live.O]]);
  const first = live.X.log.find((m: any) => m.event === 'game:started').payload;
  let table: any = stripHand(first.publicState);
  const hands = new Map<string, any[]>([[live.X.playerId, live.X.log.find((m: any) => m.event === 'game:started').payload.hand], [live.O.playerId, live.O.log.find((m: any) => m.event === 'game:started').payload.hand]]);
  const expected: any[] = [];
  let skippedCheck = false;
  let penalties = 0;
  const countOf = (c: any, ev: string) => c.log.filter((m: any) => m.event === ev).length;
  const wait = async (c: any, evs: string[], before: number[]) => {
    const t = Date.now();
    for (;;) {
      for (let i = 0; i < evs.length; i++) { const hits = c.log.filter((m: any) => m.event === evs[i]); if (hits.length > before[i]) return { ev: evs[i], payload: hits[before[i]].payload }; }
      if (Date.now() - t > 5000) throw new Error(`timed out waiting for ${evs}`);
      await sleep(15);
    }
  };
  for (let i = 0; i < steps && !table.gameOver; i++) {
    const id = table.players[table.currentTurn].id as string;
    const c = byId.get(id)!;
    const hand = hands.get(id)!;
    const legal = pkg.legalPlays(table, hand, id);
    const before = [countOf(c, 'chkobe:move'), countOf(c, 'chkobe:drew'), countOf(c, 'error')];
    const penaltiesBefore = countOf(c, 'chkobe:check_penalty');
    if (legal.length > 0) {
      const card = legal[0];
      const secondToLast = hand.length === 2;
      const declareCheck = secondToLast && skippedCheck; // the first time, forget to call "check": a penalty is charged at their next play
      if (secondToLast && !skippedCheck) skippedCheck = true;
      const declaredSuit = card.rank === 'J' ? 'hearts' : undefined;
      c.emit('chkobe:play', { roomId: live.roomId, playerId: id, cardId: card.id, declaredSuit, declareCheck });
      const r = await wait(c, ['chkobe:move', 'error'], [before[0], before[2]]);
      assert.equal(r.ev, 'chkobe:move', `step ${i}: the server refused a card the shared rules call legal`);
      expected.push({ type: 'play', playerId: id, card, ...(declaredSuit ? { declaredSuit } : {}) });
      if (declareCheck) expected.push({ type: 'check', playerId: id });
      table = stripHand(r.payload.publicState);
    } else {
      c.emit('chkobe:draw', { roomId: live.roomId, playerId: id });
      const r = await wait(c, ['chkobe:drew', 'error'], [before[1], before[2]]);
      assert.equal(r.ev, 'chkobe:drew', `step ${i}: draw refused`);
      expected.push({ type: 'draw', playerId: id, count: r.payload.count });
      table = stripHand(r.payload.publicState);
    }
    penalties += countOf(c, 'chkobe:check_penalty') - penaltiesBefore;
    await sleep(40); // the private hand updates follow the public event
    for (const [pid, cl] of byId) { const h = cl.log.filter((m: any) => m.event === 'chkobe:hand_update'); if (h.length) hands.set(pid, h[h.length - 1].payload.hand); }
  }
  return { table, expected, hands, penalties };
}

test('record: game.ended carries the public actions in order, the setup and the final table, and never a hand', async () => {
  const live = await startQueued('rec');
  const { table, expected, hands, penalties } = await playReal(live, 40);
  assert.ok(expected.filter((a) => a.type === 'play').length >= 5 && expected.some((a) => a.type === 'draw'), 'a real sequence with plays and draws');
  live.X.emit('game:resign', { roomId: live.roomId, playerId: live.X.playerId });
  const t = Date.now();
  let data: any;
  for (;;) {
    data = hooks.find((h) => h.event === 'game.ended' && h.body.data.matchId === live.roomId)?.body.data;
    if (data || Date.now() - t > 6000) break;
    await sleep(25);
  }
  assert.ok(data, 'game.ended was sent');
  const recorded = data.moves.filter((m: any) => m.type !== 'penalty');
  for (const m of recorded.filter((x: any) => x.type === 'draw')) {
    assert.equal(typeof m.reshuffled, 'boolean');
    assert.ok(Number.isInteger(m.deckCount) && m.deckCount >= 0, 'the public deck size after the draw');
  }
  assert.deepEqual(recorded.map(({ reshuffled, deckCount, ...rest }: any) => rest), expected, 'every play, draw and check call, in order, with the cards played');
  if (process.env.DEBUG_REC) console.log('REC penalties', penalties, 'actions', data.moves.length);
  assert.equal(data.moves.filter((m: any) => m.type === 'penalty').length, penalties, 'one penalty entry for each "check" that was forgotten and charged');
  assert.deepEqual(data.snapshot.table, table, 'the public table the server last showed');
  assert.deepEqual(data.setup.groups.flat().sort(), [live.X.playerId, live.O.playerId].sort(), 'the teams are kept');
  assert.equal(data.rulesVersion, pkg.RULES_VERSION);
  // it rebuilds from the webhook data alone
  const again = pkg.buildMatchRecord(data.setup, data.moves);
  assert.ok(again.ok);
  assert.deepEqual(again.record.snapshot, data.snapshot);
  // hidden information: no card that is still in a hand appears anywhere in the record
  const text = JSON.stringify({ moves: data.moves, setup: data.setup, snapshot: data.snapshot });
  for (const [, hand] of hands) for (const card of hand) assert.equal(text.includes(`"id":"${card.id}"`), false, `${card.id} is still in a hand, so it must not be in the record`);
  assert.equal(/"hand"|"hands"/.test(text), false);
  // the secret cards travel next to the record (to the tenant only): they fit it, and give back each player's real hand
  assert.ok(data.reveal, 'the cards each player was dealt and drew are sent with the record');
  const rec = { setup: data.setup, moves: data.moves, snapshot: data.snapshot };
  assert.deepEqual(pkg.verifyReveal(rec, data.reveal), { ok: true });
  for (const [id, hand] of hands) {
    const rebuilt = pkg.handsOf(rec, data.reveal, id);
    assert.ok(rebuilt.ok, `${id}'s hand can be rebuilt`);
    assert.deepEqual(rebuilt.hands[rebuilt.hands.length - 1].map((c: any) => c.id).sort(), hand.map((c: any) => c.id).sort(), `${id}'s hand rebuilt from the reveal is the hand they really held`);
  }
});

test('record: a match with no actions sends an empty list and the table as dealt', async () => {
  const live = await startQueued('rec0');
  live.X.emit('game:resign', { roomId: live.roomId, playerId: live.X.playerId });
  const t = Date.now();
  let data: any;
  for (;;) {
    data = hooks.find((h) => h.event === 'game.ended' && h.body.data.matchId === live.roomId)?.body.data;
    if (data || Date.now() - t > 6000) break;
    await sleep(25);
  }
  assert.deepEqual(data.moves, []);
  assert.deepEqual(data.snapshot.table, data.setup.table);
});
