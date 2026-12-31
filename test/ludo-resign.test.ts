/**
 * Resigning from a Ludo match of three or more is a forfeit: the seat leaves the GAME (not only the room), everyone else is
 * told, and play goes on with the next player's clock. It used to leave the seat in the game, say nothing, and cancel the clock,
 * so the match waited for a player who was gone, forever.
 * Also: the AFK clock is re-armed after every turn (the room never stored `afkTimeoutEnabled`, so only the opening clock ran).
 * Real sockets, the real ludo handlers and routes; only `fetch` is replaced.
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
let pkg: any;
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
  pkg = await import('@beta-gamer/ludo');
  gsm = (await import('../src/lib/game-engine-multi/GameStateManager')).gameStateManager;
  httpServer = http.createServer();
  io = new Server(httpServer, { path: '/socket/io', serverClient: false } as any);
  (await import('../src/lib/games/ludo/socket-handlers')).initializeLudoHandlers(io);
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
  constructor(public socket: ClientSocket, public playerId: string) {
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

async function seat(id: string) {
  const { session, tokens } = await service.createSession(owner.getOwnerTenant(), 'ludo', [{ id, displayName: id }], 'live', 'private');
  const socket = connect(`http://127.0.0.1:${port}/ludo`, { path: '/socket/io', auth: { token: tokens[id] }, transports: ['websocket'], reconnection: false });
  const client = new Client(socket, id);
  await new Promise<void>((res, rej) => { socket.on('connect', () => res()); socket.on('connect_error', rej); });
  return { client, sessionId: session.id as string };
}

/** A match of `n` players, each its own hosted ticket (the way a tenant starts one). */
async function startMatch(tag: string, n: number) {
  const { default: eventbus } = await import('../src/lib/socket/eventbus');
  const { resolveMatchConfig } = await import('../src/lib/games/shared/game-configs');
  const tenantId = owner.getOwnerTenant().id as string;
  const config = resolveMatchConfig('ludo' as any, undefined);
  const call = <T>(event: string, extra: Record<string, unknown>) =>
    new Promise<T>((resolve) => (eventbus as any).dispatch(event, { game: 'ludo', tenantId, config, ...extra, callback: resolve }));
  const seats = [];
  for (let i = 0; i < n; i++) seats.push(await seat(`${tag}-${i}`));
  const tickets: string[] = [];
  for (const s of seats) {
    const t = await call<{ ticketId: string }>('hosted:create_ticket_request', {});
    await call('hosted:add_player_request', { ticketId: t.ticketId, playerId: s.client.playerId });
    await call('hosted:promote_ticket_request', { ticketId: t.ticketId });
    tickets.push(t.ticketId);
  }
  await call('hosted:start_match_request', { groupIds: tickets });
  const g = await seats[0].client.next('game:started', 8000);
  const order: string[] = g.state.players.map((p: any) => p.id);
  const by = new Map<string, Client>(seats.map((s) => [s.client.playerId, s.client]));
  const sessions = new Map<string, string>(seats.map((s) => [s.client.playerId, s.sessionId]));
  const room = () => gsm.getRoom(g.roomId) as any;
  return { by, sessions, order, roomId: g.roomId as string, room, state: () => room().gameData.gameState };
}
type Match = Awaited<ReturnType<typeof startMatch>>;

const resign = (m: Match, id: string) => m.by.get(id)!.emit('game:resign', { roomId: m.roomId, playerId: id });
const forfeits = (c: Client) => c.all('ludo:player_forfeited').map((x) => x.payload);
/** The player.resigned webhooks sent for this match. */
const resignedHooks = (m: Match) => hooks.filter((h) => h.event === 'player.resigned' && h.body.data.matchId === m.roomId).map((h) => h.body.data);
async function waitFor(check: () => boolean, ms = 4000) { const t = Date.now(); while (!check() && Date.now() - t < ms) await sleep(25); return check(); }
const ended = (m: Match) => hooks.filter((h) => h.event === 'game.ended' && h.body.data.matchId === m.roomId).map((h) => h.body.data);

/** The player on turn rolls, then (if they can) moves; waits for the server's answer. */
async function playOne(m: Match) {
  const st = m.state();
  const cur = st.players[st.currentTurn].id as string;
  const c = m.by.get(cur)!;
  const since = Date.now();
  if (!st.rolled) {
    c.emit('ludo:roll', { roomId: m.roomId, playerId: cur });
    await c.next('ludo:rolled', 4000, since);
  } else {
    c.emit('ludo:move', { roomId: m.roomId, playerId: cur, tokenId: st.movableTokens[0] });
    await c.next('ludo:moved', 4000, since);
  }
  return cur;
}

test('a player NOT on turn resigns from three: their seat leaves the game, everyone is told, play goes on without them', async () => {
  const m = await startMatch('rs1', 3);
  const [first, leaver, third] = m.order;
  assert.equal(m.room().gameData.afkTimeoutEnabled, true, 'the room remembers that clocks are on');
  const mark = Date.now();
  resign(m, leaver);
  for (const id of m.order) await m.by.get(id)!.next('ludo:player_forfeited', 3000, mark);
  for (const id of m.order) {
    const f = forfeits(m.by.get(id)!);
    assert.equal(f.length, 1, `${id} was told once`);
    assert.equal(f[0].playerId, leaver);
    assert.equal(f[0].reason, 'resignation');
    assert.deepEqual(f[0].state.players.map((p: any) => p.id), [first, third], 'the announced state has no seat for them');
  }
  assert.deepEqual(m.state().players.map((p: any) => p.id), [first, third], 'the game state lost the seat');
  assert.deepEqual(m.room().players.map((p: any) => p.id), [first, third], 'and so did the room');
  assert.equal(m.room().state, 'playing');
  assert.equal(gsm.getRoomByPlayerId(leaver), undefined, 'the resigner is free');
  assert.equal(m.by.get(first)!.all('game:over').length, 0, 'the match is not over');
  assert.equal(ended(m).length, 0, 'and not reported yet');
  // the player on turn has a fresh clock (a roll), announced to the others
  const clock = await m.by.get(third)!.next('ludo:turn_clock', 3000, mark);
  assert.equal(clock.playerId, first);
  assert.equal(clock.action, 'roll');
  // play goes on: six more actions, all accepted, turns only ever go to the two left
  const leaverMark = Date.now();
  for (let i = 0; i < 6; i++) {
    const who = await playOne(m);
    assert.ok(who === first || who === third, `turn went to ${who}`);
    await sleep(40);
  }
  assert.equal(m.by.get(first)!.all('error').length, 0, 'no action was refused');
  assert.equal(m.by.get(third)!.all('error').length, 0);
  assert.equal(m.by.get(leaver)!.log.filter((x) => x.at >= leaverMark).length, 0, 'the one who resigned hears nothing more from the match');
});

test('the player ON TURN resigns from three: the turn passes to the next player, who can roll at once and has a clock', async () => {
  const m = await startMatch('rs2', 3);
  const [first, second, third] = m.order;
  const mark = Date.now();
  resign(m, first);
  const f = await m.by.get(second)!.next('ludo:player_forfeited', 3000, mark);
  assert.equal(f.playerId, first);
  assert.equal(f.state.players[f.state.currentTurn].id, second, 'the announced state already says whose turn it is');
  assert.equal(m.state().players[m.state().currentTurn].id, second);
  assert.equal(m.room().players[m.room().currentTurn].id, second, 'room and game agree on whose turn it is');
  const clock = await m.by.get(third)!.next('ludo:turn_clock', 3000, mark);
  assert.deepEqual([clock.playerId, clock.action], [second, 'roll']);
  const c = m.by.get(second)!;
  c.emit('ludo:roll', { roomId: m.roomId, playerId: second });
  await c.next('ludo:rolled', 3000, mark);
  assert.equal(c.all('error').length, 0, 'the next player was not told "Not your turn"');
});

test('someone else resigns while the player on turn has rolled and not moved: the roll stands and the clock is for the MOVE', async () => {
  const m = await startMatch('rs3', 3);
  const [first, second, third] = m.order;
  // red has rolled a 6 and has a token to move
  const s = pkg.initialState(m.order);
  s.dice = 6; s.rolled = true;
  m.room().gameData.gameState = pkg.toWire(s);
  gsm.setGameData(m.roomId, m.room().gameData);
  const before = m.state();
  assert.equal(before.rolled, true);
  const mark = Date.now();
  resign(m, third);
  const f = await m.by.get(first)!.next('ludo:player_forfeited', 3000, mark);
  assert.equal(f.playerId, third);
  assert.equal(m.state().rolled, true, 'the die is still theirs');
  assert.equal(m.state().dice, 6);
  assert.equal(m.state().players[m.state().currentTurn].id, first);
  const clock = await m.by.get(second)!.next('ludo:turn_clock', 3000, mark);
  assert.deepEqual([clock.playerId, clock.action], [first, 'move']);
});

test('three become two, then the last rival resigns: the one left wins, reported once as a resignation, and the record replays', async () => {
  const m = await startMatch('rs4', 3);
  const [a, b, c] = m.order;
  hooks.length = 0;
  resign(m, b);
  await m.by.get(a)!.next('ludo:player_forfeited', 3000);
  // a little play so the record has actions in it
  for (let i = 0; i < 4; i++) { await playOne(m); await sleep(40); }
  const mark = Date.now();
  const loser = m.state().players[m.state().currentTurn].id === c ? c : c; // c resigns whatever the turn is
  resign(m, loser);
  const over = await m.by.get(a)!.next('game:over', 4000, mark);
  assert.equal(over.winner, a);
  assert.equal(over.reason, 'resignation');
  await sleep(800);
  assert.equal(m.by.get(a)!.all('game:over').length, 1, 'announced once');
  const e = ended(m);
  assert.equal(e.length, 1, 'reported once');
  assert.equal(e[0].result.reason, 'resignation');
  assert.equal(String(e[0].result.winner), a);
  assert.ok(e[0].moves.some((x: any) => x.type === 'remove' && x.playerId === b), 'the first resignation is in the record');
  const again = pkg.buildMatchRecord(e[0].setup, e[0].moves);
  assert.ok(again.ok, 'the record is a legal game that replays');
});

test('a forfeit by inactivity still goes through the same path: reason "afk_timeout", and the clock carries on for the next player', async () => {
  const m = await startMatch('rs5', 3);
  const [first, second, third] = m.order;
  const start = Date.now();
  const f = await m.by.get(third)!.next('ludo:player_forfeited', 25000, start);
  assert.equal(f.playerId, first, 'the player who never rolled');
  assert.equal(f.reason, 'afk_timeout');
  assert.deepEqual(f.state.players.map((p: any) => p.id), [second, third]);
  const clock = await m.by.get(third)!.next('ludo:turn_clock', 3000, start + 14000);
  assert.deepEqual([clock.playerId, clock.action], [second, 'roll'], 'the clock was re-armed for the next player');
});

test('the clock is re-armed after every turn, not only the opening one', async () => {
  const m = await startMatch('rs6', 2);
  const first = m.order[0];
  const c = m.by.get(first)!;
  const clocksAtStart = c.all('ludo:turn_clock').length;
  const mark = Date.now();
  c.emit('ludo:roll', { roomId: m.roomId, playerId: first });
  await c.next('ludo:rolled', 3000, mark);
  // a roll with no move to make hands the turn on after the animation; a roll with a move starts the MOVE clock at once.
  // Either way a new clock is announced after the roll.
  const t = Date.now();
  while (c.all('ludo:turn_clock').length <= clocksAtStart && Date.now() - t < 6000) await sleep(40);
  assert.ok(c.all('ludo:turn_clock').length > clocksAtStart, 'a new clock was announced after the roll');
});

test('a player who is not seated cannot resign someone else, and a two-player resign still ends the match as before', async () => {
  const m = await startMatch('rs7', 3);
  const [a, b] = m.order;
  const intruder = m.by.get(a)!;
  const mark = Date.now();
  intruder.emit('game:resign', { roomId: m.roomId, playerId: b });
  assert.equal((await intruder.next('error', 3000, mark)).message, 'Not your seat');
  assert.equal(m.state().players.length, 3, 'nothing changed');
  const two = await startMatch('rs8', 2);
  hooks.length = 0;
  resign(two, two.order[1]);
  const over = await two.by.get(two.order[0])!.next('game:over', 4000);
  assert.equal(over.winner, two.order[0]);
  assert.equal(over.reason, 'resignation');
});

test('someone who sits BEFORE the player on turn resigns: the turn stays with that player, and the room and the game agree on who it is', async () => {
  const m = await startMatch('rs9', 3);
  const [seat0, , seat2] = m.order;
  // seat 2 is on turn (the room is told the same way a real turn change tells it)
  const s = pkg.initialState(m.order);
  s.currentTurn = 2;
  m.room().gameData.gameState = pkg.toWire(s);
  gsm.setGameData(m.roomId, m.room().gameData);
  gsm.setTurn(m.roomId, 2);
  const mark = Date.now();
  resign(m, seat0);
  await m.by.get(seat2)!.next('ludo:player_forfeited', 3000, mark);
  assert.equal(m.state().players[m.state().currentTurn].id, seat2, 'the game: still their turn');
  assert.equal(m.room().players[m.room().currentTurn].id, seat2, 'the room: the same player (the room\'s own turn index would have pointed at someone else)');
  const clock = await m.by.get(seat2)!.next('ludo:turn_clock', 3000, mark);
  assert.equal(clock.playerId, seat2, 'and the clock is theirs');
});

test('the tenant is told AT ONCE when someone resigns from a match that goes on, with the resigner\'s own session, so their stake can be settled', async () => {
  const m = await startMatch('rs10', 3);
  const [, leaver] = m.order;
  hooks.length = 0;
  resign(m, leaver);
  assert.ok(await waitFor(() => resignedHooks(m).length > 0), 'player.resigned was sent');
  const sent = resignedHooks(m);
  assert.equal(sent.length, 1, 'once');
  assert.equal(sent[0].playerId, leaver);
  assert.equal(sent[0].reason, 'resignation');
  assert.equal(sent[0].sessionId, m.sessions.get(leaver), 'the session is the RESIGNER\'s own, not the first player\'s');
  assert.equal(ended(m).length, 0, 'the match itself is not reported');
});

test('a player who already holds a finishing place is not reported as having given up: leaving costs them nothing', async () => {
  const m = await startMatch('rs11', 3);
  const [first, placed] = m.order;
  const s = pkg.initialState(m.order);
  s.players.find((p: any) => p.id === placed).tokens.forEach((t: any) => { t.position = 57; t.finished = true; });
  s.winners = [placed];
  m.room().gameData.gameState = pkg.toWire(s);
  gsm.setGameData(m.roomId, m.room().gameData);
  hooks.length = 0;
  const mark = Date.now();
  resign(m, placed);
  await m.by.get(first)!.next('ludo:player_forfeited', 3000, mark); // the seat still leaves the game
  await sleep(800);
  assert.equal(resignedHooks(m).length, 0, 'no stake is forfeited: they are paid their place when the match ends');
});

test('the resignation that ENDS the match sends no player.resigned (the match-end report says it all); the earlier one did', async () => {
  const m = await startMatch('rs12', 3);
  const [a, b, c] = m.order;
  hooks.length = 0;
  resign(m, b);
  assert.ok(await waitFor(() => resignedHooks(m).length === 1));
  const mark = Date.now();
  resign(m, c);
  await m.by.get(a)!.next('game:over', 4000, mark);
  await sleep(800);
  const sent = resignedHooks(m);
  assert.deepEqual(sent.map((x: any) => x.playerId), [b], 'only the first');
  assert.equal(ended(m).length, 1);
});
