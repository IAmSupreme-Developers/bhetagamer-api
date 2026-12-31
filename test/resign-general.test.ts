/**
 * Resigning is a forfeit, for every game: the match goes on while two or more GROUPS (a player alone, or a team) are still in it,
 * and ends when one group is left. It used to end when one PLAYER was left, and a game with its own list of seats (ludo, chkobe)
 * was never told the seat had gone.
 *  - the shared rule, with teams (fake sockets, the real room manager and the real shared handler)
 *  - chkobe over real sockets (three players)
 * Ludo has its own file: ludo-resign.test.ts.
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
let gsm: any;
let registerBaseHandlers: any;
const open: ClientSocket[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  globalThis.fetch = (async (url: any, init?: any) => {
    if (String(url).startsWith('http://tenant.test/')) hooks.push({ event: init.headers['X-BetaGamer-Event'], body: JSON.parse(init.body) });
    return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  service = await import('../src/lib/gaas/service');
  owner = await import('../src/lib/gaas/owner');
  gsm = (await import('../src/lib/game-engine-multi/GameStateManager')).gameStateManager;
  ({ registerBaseHandlers } = await import('../src/lib/games/shared/multi/socket-base'));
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

// ── the shared rule, with teams ───────────────────────────────────────────────────────────────────────────────────────
function fakeSocket(id: string) {
  const handlers = new Map<string, (d: any) => void>();
  const sent: Array<{ event: string; payload: any }> = [];
  const left: string[] = [];
  return {
    id, sent, left,
    on: (e: string, fn: (d: any) => void) => { handlers.set(e, fn); },
    emit: (event: string, payload: any) => { sent.push({ event, payload }); },
    join: () => {}, leave: (r: string) => { left.push(r); },
    fire: (e: string, d?: any) => handlers.get(e)?.(d),
  };
}
const nsStub: any = { to: () => ({ emit: () => {} }) };

/** A room in play with the given sides: `sides` is [[playerIds of side 0], [side 1], ...]. */
function table(tag: string, sides: string[][]) {
  const ids = sides.flat().map((p) => `${tag}-${p}`);
  const players = ids.map((id) => ({ id, socketId: `sock-${id}`, username: id }));
  const room = gsm.createRoom('ludo', players.length, players[0] as any);
  for (const p of players.slice(1)) gsm.addPlayerToRoom(room.id, p as any);
  gsm.setGroups(room.id, sides.map((s) => s.map((p) => `${tag}-${p}`)));
  room.state = 'playing';
  const overs: Array<{ winner: string | undefined; reason: string }> = [];
  const lefts: string[] = [];
  const socks = new Map<string, ReturnType<typeof fakeSocket>>();
  for (const p of players) {
    const s = fakeSocket(p.socketId);
    registerBaseHandlers(s, nsStub, 'ludo', (_r: string, winner: string | undefined, reason: string) => overs.push({ winner, reason }), undefined, undefined, undefined,
      { onSeatLeft: (_roomId: string, playerId: string) => lefts.push(playerId) });
    socks.set(p.id, s);
  }
  const resign = (p: string) => socks.get(`${tag}-${p}`)!.fire('game:resign', { roomId: room.id, playerId: `${tag}-${p}` });
  return { room, overs, lefts, socks, resign, id: (p: string) => `${tag}-${p}`, now: () => gsm.getRoom(room.id) as any };
}

test('three singles: the first resign leaves two groups, so the match goes on, the game is told, and the resigner leaves the room', () => {
  const t = table('g3', [['a'], ['b'], ['c']]);
  t.resign('b');
  assert.deepEqual(t.overs, [], 'not over');
  assert.deepEqual(t.lefts, [t.id('b')], 'the game was told the seat left');
  assert.equal(t.now().state, 'playing');
  assert.deepEqual(t.now().players.map((p: any) => p.id), [t.id('a'), t.id('c')]);
  assert.deepEqual(t.socks.get(t.id('b'))!.left, [t.room.id], 'and they stopped hearing from the room');
  t.resign('c');
  assert.deepEqual(t.overs, [{ winner: t.id('a'), reason: 'resignation' }], 'one group left: it wins');
  assert.deepEqual(t.lefts, [t.id('b')], 'the game was not asked to drop a seat for the resignation that ended the match');
});

test('two teams of two: the match ends when a TEAM is gone, not when one player is left', () => {
  const t = table('g22', [['a1', 'a2'], ['b1', 'b2']]);
  t.resign('b1');
  assert.deepEqual(t.overs, [], 'one of them is still there: not over');
  assert.deepEqual(t.lefts, [t.id('b1')]);
  assert.equal(t.now().players.length, 3);
  t.resign('b2');
  assert.equal(t.overs.length, 1, 'their team is gone: over');
  const o: any = t.overs[0];
  assert.equal(o.reason, 'resignation');
  assert.ok([t.id('a1'), t.id('a2')].includes(o.winner), 'won by the other team');
  assert.equal(t.now().players.length, 2, 'both of the winning team are still in the room (a player count of two would have ended it earlier, and wrongly)');
});

test('three sides, one a team of two: a teammate resigning does not end it, and their team can still win', () => {
  const t = table('g211', [['a1', 'a2'], ['b'], ['c']]);
  t.resign('a1');
  assert.deepEqual(t.overs, []);
  t.resign('b');
  assert.deepEqual(t.overs, [], 'a2 and c are two groups');
  t.resign('c');
  assert.deepEqual(t.overs, [{ winner: t.id('a2'), reason: 'resignation' }]);
});

test('two singles: resigning ends the match at once (as it always did)', () => {
  const t = table('g1v1', [['a'], ['b']]);
  t.resign('a');
  assert.deepEqual(t.overs, [{ winner: t.id('b'), reason: 'resignation' }]);
  assert.deepEqual(t.lefts, [], 'no seat to drop: the match is over');
  assert.deepEqual(t.socks.get(t.id('a'))!.left, [], 'and the loser still hears the game over');
});

test('a resign from a player who does not hold the seat is refused and changes nothing', () => {
  const t = table('gx', [['a'], ['b'], ['c']]);
  t.socks.get(t.id('a'))!.fire('game:resign', { roomId: t.room.id, playerId: t.id('b') });
  assert.equal(t.socks.get(t.id('a'))!.sent.find((m) => m.event === 'error')?.payload.message, 'Not your seat');
  assert.equal(t.now().players.length, 3);
  assert.deepEqual(t.lefts, []);
});

test('groupsRemaining counts sides, not players, and an unstamped player is a side of one', () => {
  const t = table('gc', [['a1', 'a2'], ['b']]);
  assert.equal(gsm.groupsRemaining(t.room.id), 2);
  assert.equal(gsm.groupsRemaining(t.room.id, t.id('b')), 1);
  assert.equal(gsm.groupsRemaining(t.room.id, t.id('a1')), 2);
  assert.equal(gsm.groupsRemaining('no-such-room'), 0);
  const solo = gsm.createRoom('ludo', 2, { id: 'u1', socketId: 's-u1', username: 'u1' } as any);
  gsm.addPlayerToRoom(solo.id, { id: 'u2', socketId: 's-u2', username: 'u2' } as any);
  assert.equal(gsm.groupsRemaining(solo.id), 2, 'no groups stamped: each player is their own');
});

// ── chkobe over real sockets ──────────────────────────────────────────────────────────────────────────────────────────
class Client {
  log: Array<{ event: string; payload: any; at: number }> = [];
  constructor(public socket: ClientSocket, public playerId: string) {
    socket.onAny((event: string, payload: any) => this.log.push({ event, payload, at: Date.now() }));
    open.push(socket);
  }
  emit(event: string, payload?: unknown) { this.socket.emit(event, payload); }
  async next(event: string, ms = 5000, since = 0): Promise<any> {
    const t = Date.now();
    for (;;) {
      const hit = this.log.find((m) => m.event === event && m.at >= since);
      if (hit) return hit.payload;
      if (Date.now() - t > ms) throw new Error(`timed out waiting for "${event}"`);
      await sleep(15);
    }
  }
}
async function chkobeMatch(tag: string, n: number) {
  const { default: eventbus } = await import('../src/lib/socket/eventbus');
  const { resolveMatchConfig } = await import('../src/lib/games/shared/game-configs');
  const tenantId = owner.getOwnerTenant().id as string;
  const config = resolveMatchConfig('chkobe' as any, undefined);
  const call = <T>(event: string, extra: Record<string, unknown>) =>
    new Promise<T>((resolve) => (eventbus as any).dispatch(event, { game: 'chkobe', tenantId, config, ...extra, callback: resolve }));
  const clients: Client[] = [];
  for (let i = 0; i < n; i++) {
    const id = `${tag}-${i}`;
    const { tokens } = await service.createSession(owner.getOwnerTenant(), 'chkobe', [{ id, displayName: id }], 'live', 'private');
    const socket = connect(`http://127.0.0.1:${port}/chkobe`, { path: '/socket/io', auth: { token: tokens[id] }, transports: ['websocket'], reconnection: false });
    const c = new Client(socket, id);
    await new Promise<void>((res, rej) => { socket.on('connect', () => res()); socket.on('connect_error', rej); });
    clients.push(c);
  }
  const tickets: string[] = [];
  for (const c of clients) {
    const t = await call<{ ticketId: string }>('hosted:create_ticket_request', {});
    await call('hosted:add_player_request', { ticketId: t.ticketId, playerId: c.playerId });
    await call('hosted:promote_ticket_request', { ticketId: t.ticketId });
    tickets.push(t.ticketId);
  }
  await call('hosted:start_match_request', { groupIds: tickets });
  const g = await clients[0].next('game:started', 8000);
  const by = new Map(clients.map((c) => [c.playerId, c]));
  const room = () => gsm.getRoom(g.roomId) as any;
  const order: string[] = room().gameData.gameState.players.map((p: any) => p.id);
  return { by, room, order, roomId: g.roomId as string };
}
const consistent = (room: any) => {
  const gd = room.gameData;
  assert.deepEqual(room.players.map((p: any) => p.id), gd.gameState.players.map((p: any) => p.id), 'the room and the game keep the same seats');
  assert.equal(room.players[room.currentTurn].id, gd.gameState.players[gd.gameState.currentTurn].id, 'and agree on whose turn it is');
};

test('chkobe, three players: a resignation takes the seat out of the table, tells the others, and the match goes on', async () => {
  const m = await chkobeMatch('ck1', 3);
  const turnId = m.room().gameData.gameState.players[m.room().gameData.gameState.currentTurn].id as string;
  const leaver = m.order.find((id) => id !== turnId)!; // someone who is NOT on turn
  const rest = m.order.filter((id) => id !== leaver);
  const mark = Date.now();
  m.by.get(leaver)!.emit('game:resign', { roomId: m.roomId, playerId: leaver });
  for (const id of rest) {
    const f = await m.by.get(id)!.next('chkobe:player_forfeited', 3000, mark);
    assert.equal(f.playerId, leaver);
    assert.equal(f.reason, 'resignation');
  }
  assert.equal(m.room().state, 'playing');
  assert.deepEqual(m.room().gameData.gameState.players.map((p: any) => p.id).sort(), [...rest].sort(), 'the table lost the seat');
  consistent(m.room());
  assert.equal(m.by.get(rest[0])!.log.some((x) => x.event === 'game:over'), false, 'not over');
  assert.equal(hooks.filter((h) => h.event === 'game.ended' && h.body.data.matchId === m.roomId).length, 0, 'not reported yet');
  const t0 = Date.now();
  while (!hooks.some((h) => h.event === 'player.resigned' && h.body.data.matchId === m.roomId) && Date.now() - t0 < 3000) await sleep(25);
  const told = hooks.filter((h) => h.event === 'player.resigned' && h.body.data.matchId === m.roomId).map((h) => h.body.data);
  assert.deepEqual(told.map((x: any) => x.playerId), [leaver], 'the tenant is told at once, once');
  const sentAfter = m.by.get(leaver)!.log.filter((x) => x.at > mark + 300).length;
  assert.equal(sentAfter, 0, 'the one who resigned hears nothing more');
});

test('chkobe: the player ON TURN resigns: the turn passes on, the room and the table agree, and the last resignation ends it once', async () => {
  const m = await chkobeMatch('ck2', 3);
  const turnId = m.room().gameData.gameState.players[m.room().gameData.gameState.currentTurn].id as string;
  const mark = Date.now();
  m.by.get(turnId)!.emit('game:resign', { roomId: m.roomId, playerId: turnId });
  const others = m.order.filter((id) => id !== turnId);
  await m.by.get(others[0])!.next('chkobe:player_forfeited', 3000, mark);
  consistent(m.room());
  assert.notEqual(m.room().gameData.gameState.players[m.room().gameData.gameState.currentTurn].id, turnId);
  // the next one resigns too: one is left and wins
  hooks.length = 0;
  const second = m.room().gameData.gameState.players[m.room().gameData.gameState.currentTurn].id as string;
  const winner = others.find((id) => id !== second)!;
  const mark2 = Date.now();
  m.by.get(second)!.emit('game:resign', { roomId: m.roomId, playerId: second });
  const over = await m.by.get(winner)!.next('game:over', 4000, mark2);
  assert.equal(over.winner, winner);
  assert.equal(over.reason, 'resignation');
  await sleep(600);
  assert.equal(m.by.get(winner)!.log.filter((x) => x.event === 'game:over').length, 1, 'announced once');
  assert.equal(hooks.filter((h) => h.event === 'game.ended' && h.body.data.matchId === m.roomId).length, 1, 'reported once');
});
