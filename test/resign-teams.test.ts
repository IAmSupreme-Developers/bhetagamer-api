/**
 * A team of two and one of them resigns (chkobe, the only game here whose groups can hold more than one player), over real sockets:
 * the match goes on for the other side AND for the resigner's teammate, only the resigner is out and only the resigner is
 * reported to the tenant; when the teammate goes too, that side is gone and the other side wins, once.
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
  log: Array<{ event: string; payload: any; at: number }> = [];
  constructor(public socket: ClientSocket, public playerId: string, public sessionId: string) {
    socket.onAny((event: string, payload: any) => this.log.push({ event, payload, at: Date.now() }));
    open.push(socket);
  }
  emit(event: string, payload?: unknown) { this.socket.emit(event, payload); }
  all(event: string) { return this.log.filter((m) => m.event === event); }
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

/** `shape` = the size of each side, e.g. [2, 2] is two teams of two; every side is one hosted ticket. */
async function teamMatch(tag: string, shape: number[]) {
  const { default: eventbus } = await import('../src/lib/socket/eventbus');
  const { resolveMatchConfig, GAME_TABLES } = await import('../src/lib/games/shared/game-configs');
  const tenantId = owner.getOwnerTenant().id as string;
  // Teams are off in chkobe's shipped table (one player to a group, for now). The team machinery (one side, one place, the end report, a teammate
  // resigning) is kept working for when team modes come back, so this file turns teams on for ITS OWN process (every test file is its own process).
  (GAME_TABLES as any).chkobe = { groups: { min: 2, max: 8 }, groupSize: { min: 1, max: 2 } };
  const config = resolveMatchConfig('chkobe' as any, { groupMaxSize: 2, minGroups: 2, maxGroups: 8 });
  const call = <T>(event: string, extra: Record<string, unknown>) =>
    new Promise<T>((resolve) => (eventbus as any).dispatch(event, { game: 'chkobe', tenantId, config, ...extra, callback: resolve }));
  const sides: Client[][] = [];
  const tickets: string[] = [];
  for (let s = 0; s < shape.length; s++) {
    const t = await call<{ ticketId: string }>('hosted:create_ticket_request', {});
    const side: Client[] = [];
    for (let k = 0; k < shape[s]; k++) {
      const id = `${tag}-${'ABCD'[s]}${k + 1}`;
      const { session, tokens } = await service.createSession(owner.getOwnerTenant(), 'chkobe', [{ id, displayName: id }], 'live', 'private');
      const socket = connect(`http://127.0.0.1:${port}/chkobe`, { path: '/socket/io', auth: { token: tokens[id] }, transports: ['websocket'], reconnection: false });
      const c = new Client(socket, id, session.id as string);
      await new Promise<void>((res, rej) => { socket.on('connect', () => res()); socket.on('connect_error', rej); });
      await call('hosted:add_player_request', { ticketId: t.ticketId, playerId: id });
      side.push(c);
    }
    await call('hosted:promote_ticket_request', { ticketId: t.ticketId });
    sides.push(side);
    tickets.push(t.ticketId);
  }
  const all = sides.flat();
  const started = await call<any>('hosted:start_match_request', { groupIds: tickets });
  assert.ok(started, 'the match started');
  const g = await all[0].next('game:started', 8000);
  const by = new Map(all.map((c) => [c.playerId, c]));
  const room = () => gsm.getRoom(g.roomId) as any;
  return { sides, all, by, room, roomId: g.roomId as string };
}
type Match = Awaited<ReturnType<typeof teamMatch>>;

const table = (m: Match) => m.room().gameData.gameState;
const onTurn = (m: Match) => table(m).players[table(m).currentTurn].id as string;
const seatsOf = (m: Match) => table(m).players.map((p: any) => p.id as string);
const resign = (m: Match, id: string) => m.by.get(id)!.emit('game:resign', { roomId: m.roomId, playerId: id });
const resignedHooks = (m: Match) => hooks.filter((h) => h.event === 'player.resigned' && h.body.data.matchId === m.roomId).map((h) => h.body);
const endedHooks = (m: Match) => hooks.filter((h) => h.event === 'game.ended' && h.body.data.matchId === m.roomId).map((h) => h.body.data);
const consistent = (m: Match) => {
  const room = m.room();
  assert.deepEqual(room.players.map((p: any) => p.id), seatsOf(m), 'the room and the table keep the same seats');
  assert.equal(room.players[room.currentTurn].id, onTurn(m), 'and agree on whose turn it is');
};
async function waitFor(check: () => boolean, ms = 4000) { const t = Date.now(); while (!check() && Date.now() - t < ms) await sleep(25); return check(); }

/** The player on turn plays their first card that is not a jack (a jack needs a suit); waits for the server's 'chkobe:move'. */
async function playOne(m: Match) {
  const who = onTurn(m);
  const c = m.by.get(who)!;
  const hand: any[] = table(m).players.find((p: any) => p.id === who).hand;
  // try every card (the table refuses ones that do not fit the top card); if none fits, draw
  for (const card of hand.filter((x) => x.rank !== 'J')) {
    const since = Date.now();
    c.emit('chkobe:play', { roomId: m.roomId, playerId: who, cardId: card.id });
    const got = await waitFor(() => c.log.some((x) => x.at >= since && (x.event === 'chkobe:move' || x.event === 'error')), 600);
    if (got && c.log.some((x) => x.at >= since && x.event === 'chkobe:move')) return who;
  }
  const since = Date.now();
  c.emit('chkobe:draw', { roomId: m.roomId, playerId: who });
  await c.next('chkobe:drew', 3000, since);
  return who;
}

test('two teams of two: the game knows two sides, and a match of two teams really has four seats', async () => {
  const m = await teamMatch('tm0', [2, 2]);
  assert.equal(seatsOf(m).length, 4);
  assert.equal(gsm.groupsRemaining(m.roomId), 2, 'two sides');
  const ids = m.room().players.map((p: any) => p.groupId);
  assert.equal(new Set(ids).size, 2, 'the seats carry two different group ids');
  // teammates share a group id
  const [a1, a2] = m.sides[0].map((c) => m.room().players.find((p: any) => p.id === c.playerId).groupId);
  assert.equal(a1, a2);
});

test('a teammate resigns (not on turn): only they leave, their teammate stays in and keeps playing, only they are reported', async () => {
  const m = await teamMatch('tm1', [2, 2]);
  const [[a1, a2], [b1, b2]] = m.sides.map((s) => s.map((c) => c.playerId));
  const leaver = onTurn(m) === a1 ? a2 : a1;
  const mate = leaver === a1 ? a2 : a1;
  const mark = Date.now();
  resign(m, leaver);
  for (const id of [mate, b1, b2]) {
    const f = await m.by.get(id)!.next('chkobe:player_forfeited', 3000, mark);
    assert.equal(f.playerId, leaver);
    assert.equal(f.reason, 'resignation');
  }
  assert.equal(m.room().state, 'playing', 'the match is not over');
  assert.deepEqual([...seatsOf(m)].sort(), [mate, b1, b2].sort(), 'only the resigner lost a seat');
  consistent(m);
  assert.equal(gsm.groupsRemaining(m.roomId), 2, 'both sides are still in');
  assert.equal(m.by.get(mate)!.all('game:over').length, 0);
  assert.equal(endedHooks(m).length, 0);
  assert.equal(gsm.getRoomByPlayerId(leaver), undefined, 'the resigner is free');
  // reported: the resigner, once, with their own session; nobody else
  assert.ok(await waitFor(() => resignedHooks(m).length >= 1));
  await sleep(300);
  const told = resignedHooks(m);
  assert.equal(told.length, 1);
  assert.equal(told[0].data.playerId, leaver);
  assert.equal(told[0].data.sessionId ?? told[0].sessionId, m.by.get(leaver)!.sessionId, "the resigner's own session, not their teammate's");
  // the game really goes on: the next four plays are all accepted and only the three left get turns
  for (let i = 0; i < 4; i++) {
    const who = await playOne(m);
    assert.ok([mate, b1, b2].includes(who), `turn went to ${who}`);
    await sleep(40);
  }
  // (a card that does not fit the top card is refused; that is the table's rule, not a turn problem: nobody may be told "not your turn")
  for (const id of [mate, b1, b2]) assert.equal(m.by.get(id)!.all('error').filter((e) => /turn/i.test(JSON.stringify(e.payload))).length, 0, `${id} was never told it is not their turn`);
});

test('the teammate of someone who resigned can play, and can resign too: then their side is gone and the other side wins, once', async () => {
  const m = await teamMatch('tm2', [2, 2]);
  const [[a1, a2], [b1, b2]] = m.sides.map((s) => s.map((c) => c.playerId));
  resign(m, a1);
  await m.by.get(b1)!.next('chkobe:player_forfeited', 3000, 0);
  assert.equal(m.room().state, 'playing');
  hooks.length = 0;
  const mark = Date.now();
  resign(m, a2);
  const over = await m.by.get(b1)!.next('game:over', 4000, mark);
  assert.ok([b1, b2].includes(over.winner), `the winner is on the other side (got ${over.winner})`);
  assert.equal(over.reason, 'resignation');
  await sleep(600);
  for (const id of [b1, b2]) assert.equal(m.by.get(id)!.all('game:over').length, 1, `${id} told once`);
  assert.equal(endedHooks(m).length, 1, 'the match is reported once');
  assert.equal(resignedHooks(m).length, 0, 'the resignation that ends the match sends no player.resigned');
});

test('the resigner is on turn: the turn passes to the next seat, the teammate is not skipped or lost, the room and table agree', async () => {
  const m = await teamMatch('tm3', [2, 2]);
  const leaver = onTurn(m);
  const side = m.sides.find((s) => s.some((c) => c.playerId === leaver))!;
  const mate = side.find((c) => c.playerId !== leaver)!.playerId;
  const others = m.all.map((c) => c.playerId).filter((id) => id !== leaver);
  const mark = Date.now();
  resign(m, leaver);
  await m.by.get(mate)!.next('chkobe:player_forfeited', 3000, mark);
  consistent(m);
  assert.notEqual(onTurn(m), leaver);
  assert.deepEqual([...seatsOf(m)].sort(), [...others].sort());
  // everyone left gets their turn in a full circle
  const seen = new Set<string>();
  for (let i = 0; i < 6; i++) { seen.add(await playOne(m)); await sleep(40); }
  assert.deepEqual([...seen].sort(), [...others].sort(), 'all three remaining players, the teammate included, got turns');
});

test('side B loses its members one by one: while one is left it is still in, the last resignation ends the match and side A wins', async () => {
  const m = await teamMatch('tm4', [2, 2]);
  const [[a1, a2], [b1]] = m.sides.map((s) => s.map((c) => c.playerId));
  resign(m, b1);
  await m.by.get(a1)!.next('chkobe:player_forfeited', 3000, 0);
  assert.equal(m.room().state, 'playing', 'side B still has one member, so it is still in');
  assert.equal(gsm.groupsRemaining(m.roomId), 2);
  const mark = Date.now();
  resign(m, m.sides[1][1].playerId);
  const over = await m.by.get(a1)!.next('game:over', 4000, mark);
  assert.ok([a1, a2].includes(over.winner));
});

test('a team of two against two singles (three sides): a teammate resigning does not end it either', async () => {
  let m: Match;
  try { m = await teamMatch('tm5', [2, 1, 1]); } catch (e) { assert.fail(`could not start a 2+1+1 match: ${e}`); }
  assert.equal(gsm.groupsRemaining(m.roomId), 3);
  const a1 = m.sides[0][0].playerId;
  const mark = Date.now();
  resign(m, a1);
  await m.sides[1][0].next('chkobe:player_forfeited', 3000, mark);
  assert.equal(m.room().state, 'playing');
  assert.equal(gsm.groupsRemaining(m.roomId), 3, 'their side still has its other member');
  consistent(m);
});
