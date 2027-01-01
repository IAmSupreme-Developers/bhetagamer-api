/**
 * One reading of groups across the games that play two sides of one player each (tictactoe, connect4, checkers, chess, pool, archery; football has the
 * same limits and is checked in part 1 only, its realtime engine is not started here).
 *
 * Matchmaking only forms groups; what a group means is the game's business. These games cannot seat a team or a third side, so:
 *   part 1  what a tenant can ask for is held to what the game seats (the request is brought back, a table that is too big is named);
 *   part 2  the REST routes refuse such a table with a clear 422 before anything starts;
 *   part 3  over real sockets: a team cannot be built, a table of three sides is not started (and nobody is left waiting without being told),
 *           and a normal 1v1 still starts and ends, with the end report built the same way for every game (chess used to build its own).
 * Before this, asking tictactoe for three sides left the third player out without a word, checkers, chess and pool put two teammates against each
 * other, connect4 seated four people in a two-player game, and archery started nothing while answering "started".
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
import { NextRequest } from 'next/server';
// (loaded in before(): the server reads its environment when it is first imported, and imports run before the lines above)
let cfg: typeof import('../src/lib/games/shared/game-configs');
let resultGroups: typeof import('../src/lib/games/shared/result-groups').resultGroups;

/* eslint-disable @typescript-eslint/no-explicit-any */
const TWO_SIDES = ['tictactoe', 'connect4', 'checkers', 'chess', 'pool', 'archery', 'football'] as const;
const SOCKET_GAMES = ['tictactoe', 'connect4', 'checkers', 'chess', 'pool', 'archery'] as const;
const KEY = process.env.GAAS_API_KEY!;

// OBSERVED, NOT CHANGED (it changes what a tenant receives, so it needs the owner's OK): when someone resigns, the shared resign handler takes their
// seat out of the room BEFORE the match is reported, so the end report of these four lists only the winner's side. Chess and pool handle a resignation
// themselves and keep both sides in the report. Every other part of the report is the same for all six.
const REPORT_DROPS_THE_RESIGNER = new Set<string>(['tictactoe', 'connect4', 'checkers', 'archery']);

// ───────────────────────────── part 1: what a game seats ─────────────────────────────

test('a request for a bigger table is brought back to what the game seats, whatever it asks for', () => {
  for (const game of TWO_SIDES) {
    for (const ask of [{ groupMaxSize: 2 }, { groupMinSize: 2, groupMaxSize: 3 }, { maxGroups: 3 }, { minGroups: 3, maxGroups: 8 }, { groupMaxSize: 8, maxGroups: 8, minGroups: 8, groupMinSize: 8 }]) {
      const c = cfg.resolveMatchConfig(game as any, ask);
      assert.deepEqual([c.groupMinSize, c.groupMaxSize, c.minGroups, c.maxGroups], [1, 1, 2, 2], `${game} asked ${JSON.stringify(ask)}`);
    }
  }
});

test('nothing changes for a request that was fine: the same waits, the same defaults', () => {
  for (const game of TWO_SIDES) {
    assert.deepEqual(cfg.resolveMatchConfig(game as any, undefined), cfg.getMatchConfig(game as any), game);
    const c = cfg.resolveMatchConfig(game as any, { groupWaitMs: 20_000, lobbyWaitMs: 5_000 });
    assert.equal(c.groupWaitMs, 20_000);
    assert.equal(c.lobbyWaitMs, 5_000);
  }
});

test('a game with no limits of its own is left exactly as matchmaking bounds it (chkobe decides by its deck, ludo and fight-arena by their engines)', () => {
  for (const game of ['chkobe', 'ludo', 'fight-arena']) assert.equal(cfg.getTableLimits(game), undefined, game);
  const big = cfg.resolveMatchConfig('chkobe' as any, { groupMaxSize: 2, maxGroups: 4, minGroups: 2 });
  assert.deepEqual([big.groupMaxSize, big.maxGroups], [2, 4]);
  assert.equal(cfg.resolveMatchConfig('ludo' as any, undefined).maxGroups, 4);
  assert.equal(cfg.resolveMatchConfig('fight-arena' as any, { groupMaxSize: 3 }).groupMaxSize, 3);
  assert.equal(cfg.tableProblem('chkobe', { groups: 8, groupSize: 8 }), null);
  assert.equal(cfg.tableProblem('ludo', { groups: 4, groupSize: 1 }), null);
});

test('a table that is too big is named in words a tenant can read; a table that fits is not', () => {
  for (const game of TWO_SIDES) {
    assert.equal(cfg.tableProblem(game, { groups: 2, groupSize: 1 }), null, game);
    assert.equal(cfg.tableProblem(game, {}), null, 'nothing given, nothing to check');
    assert.match(cfg.tableProblem(game, { groups: 3 })!, new RegExp(`${game} seats 2 sides of 1 player; 3 groups were given`));
    assert.match(cfg.tableProblem(game, { groups: 4 })!, /4 groups were given/);
    assert.match(cfg.tableProblem(game, { groupSize: 2 })!, /a group of 2 players was given/);
    assert.ok(cfg.tableProblem(game, { groups: 0 }), 'no group at all is not a table');
  }
});

// ───────────────────────────── part 2: the routes ─────────────────────────────

const route = async (name: 'start-match' | 'submit-group', game: string, body: unknown) => {
  const mod = await import(`../src/app/v1/matchmaking/hosted/${name}/route`);
  return mod.POST(new NextRequest(`http://localhost/api/v1/matchmaking/hosted/${name}?game=${game}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${KEY}` }, body: JSON.stringify(body) })) as Promise<Response>;
};

test('start-match refuses three groups (422, table_not_supported) for every game that seats two', async () => {
  for (const game of TWO_SIDES) {
    const res = await route('start-match', game, { groupIds: ['a', 'b', 'c'], timeout_ms: 100 });
    assert.equal(res.status, 422, game);
    const body = await res.json();
    assert.equal(body.code, 'table_not_supported');
    assert.match(body.error, new RegExp(`${game} seats 2 sides of 1 player`));
  }
});

test('submit-group refuses a team (422) for every game that seats single players', async () => {
  for (const game of TWO_SIDES) {
    const res = await route('submit-group', game, { playerIds: ['x', 'y'], timeout_ms: 100 });
    assert.equal(res.status, 422, game);
    assert.equal((await res.json()).code, 'table_not_supported');
  }
});

test('the same requests are NOT refused for a game that can seat them (it gets as far as asking the game: nobody answers here, so 503)', async () => {
  for (const game of ['chkobe', 'ludo']) {
    assert.notEqual((await route('start-match', game, { groupIds: ['a', 'b', 'c'], timeout_ms: 100 })).status, 422, game);
    assert.notEqual((await route('submit-group', game, { playerIds: ['x', 'y'], timeout_ms: 100 })).status, 422, game);
  }
});

test('two groups of one go through the gate (the route asks the game; nobody answers here)', async () => {
  for (const game of TWO_SIDES) {
    assert.notEqual((await route('start-match', game, { groupIds: ['a', 'b'], timeout_ms: 100 })).status, 422, game);
    assert.notEqual((await route('submit-group', game, { playerIds: ['x'], timeout_ms: 100 })).status, 422, game);
  }
});

// ───────────────────────────── part 3: real sockets ─────────────────────────────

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
async function waitFor(check: () => boolean, ms = 4000) { const t = Date.now(); while (!check() && Date.now() - t < ms) await sleep(25); return check(); }

before(async () => {
  cfg = await import('../src/lib/games/shared/game-configs');
  resultGroups = (await import('../src/lib/games/shared/result-groups')).resultGroups;
  globalThis.fetch = (async (url: any, init?: any) => {
    if (String(url).startsWith('http://tenant.test/')) hooks.push({ event: init.headers['X-BetaGamer-Event'], body: JSON.parse(init.body) });
    return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  service = await import('../src/lib/gaas/service');
  owner = await import('../src/lib/gaas/owner');
  gsm = (await import('../src/lib/game-engine-multi/GameStateManager')).gameStateManager;
  httpServer = http.createServer();
  io = new Server(httpServer, { path: '/socket/io', serverClient: false } as any);
  (await import('../src/lib/games/tictactoe/socket-handlers')).initializeTicTacToeHandlers(io);
  (await import('../src/lib/games/connect4/socket-handlers')).initializeConnect4Handlers(io);
  (await import('../src/lib/games/checkers/socket-handlers')).initializeCheckersHandlers(io);
  (await import('../src/lib/games/chess/socket-handlers')).initializeChessGameHandlers(io);
  (await import('../src/lib/games/pool/socket-handlers')).initializePoolHandlers(io);
  (await import('../src/lib/games/archery/socket-handlers')).initializeArcheryHandlers(io);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  port = (httpServer.address() as AddressInfo).port;
});

after(async () => {
  globalThis.fetch = realFetch;
  for (const s of open) s.disconnect();
  await new Promise<void>((resolve) => io.close(() => resolve()));
});

type Seat = { id: string; socket: ClientSocket; log: Array<{ event: string; payload: any }> };

async function bus(game: string, overrides?: Record<string, number>) {
  const { default: eventbus } = await import('../src/lib/socket/eventbus');
  const tenantId = owner.getOwnerTenant().id as string;
  const config = cfg.resolveMatchConfig(game as any, overrides);
  const call = <T>(event: string, extra: Record<string, unknown>) =>
    new Promise<T>((resolve) => (eventbus as any).dispatch(event, { game, tenantId, config, ...extra, callback: resolve }));
  return {
    config,
    createTicket: () => call<{ ticketId: string }>('hosted:create_ticket_request', {}),
    addPlayer: (ticketId: string, playerId: string) => call<string>('hosted:add_player_request', { ticketId, playerId }),
    promote: (ticketId: string) => call<any>('hosted:promote_ticket_request', { ticketId }),
    start: (groupIds: string[]) => call<any>('hosted:start_match_request', { groupIds }),
  };
}

async function seat(game: string, id: string): Promise<Seat> {
  const { tokens } = await service.createSession(owner.getOwnerTenant(), game, [{ id, displayName: id }], 'live', 'private', 'live');
  const socket = connect(`http://127.0.0.1:${port}/${game}`, { path: '/socket/io', auth: { token: tokens[id] }, transports: ['websocket'], reconnection: false });
  open.push(socket);
  const s: Seat = { id, socket, log: [] };
  socket.onAny((event: string, payload: any) => s.log.push({ event, payload }));
  await new Promise<void>((res, rej) => { socket.on('connect', () => res()); socket.on('connect_error', rej); });
  return s;
}

const roomOf = (game: string, id: string) => gsm.getActiveRooms(game).find((r: any) => r.players.some((p: any) => p.id === id));
const endedFor = (matchId: string) => hooks.filter((h) => h.event === 'game.ended' && (h.body.data ?? h.body).matchId === matchId).map((h) => h.body.data ?? h.body);
let n = 0;
const tag = (game: string) => `gg${++n}-${game}`;

for (const game of SOCKET_GAMES) {
  test(`${game}: a tenant cannot build a team: the second player is refused at the ticket, even when it asks for a bigger group`, async () => {
    const t = tag(game);
    const [a, b] = [await seat(game, `${t}-A1`), await seat(game, `${t}-A2`)];
    const b1 = await bus(game, { groupMaxSize: 2 });
    assert.equal(b1.config.groupMaxSize, 1, 'the request was brought back to one player a group');
    const ticket = await b1.createTicket();
    assert.equal(await b1.addPlayer(ticket.ticketId, a.id), 'ok');
    assert.equal(await b1.addPlayer(ticket.ticketId, b.id), 'full');
  });

  test(`${game}: three sides are not started, nobody is left out silently: every one of the three is told, and nothing is created`, async () => {
    const t = tag(game);
    const seats = [await seat(game, `${t}-A1`), await seat(game, `${t}-B1`), await seat(game, `${t}-C1`)];
    const b = await bus(game);
    const tickets: string[] = [];
    for (const s of seats) {
      const tk = await b.createTicket();
      assert.equal(await b.addPlayer(tk.ticketId, s.id), 'ok');
      await b.promote(tk.ticketId);
      tickets.push(tk.ticketId);
    }
    await b.start(tickets); // the subscriber answers the bus; the matchmaker is what refuses
    assert.ok(await waitFor(() => seats.every((s) => s.log.some((m) => m.event === 'error'))), 'every player was told');
    for (const s of seats) {
      const err = s.log.find((m) => m.event === 'error')!.payload;
      assert.equal(err.code, 'TABLE_NOT_SUPPORTED', `${s.id}`);
      assert.match(err.message, new RegExp(`${game} seats 2 sides of 1 player`));
      assert.equal(s.log.some((m) => m.event === 'game:started'), false, `${s.id} was not started`);
    }
    assert.equal(roomOf(game, seats[0]!.id), undefined, 'no room was created');
    await sleep(200);
    assert.equal(hooks.some((h) => h.event === 'match.started' && JSON.stringify(h.body).includes(t)), false, 'the tenant was not told a match started');
  });

  test(`${game}: a normal 1v1 starts, and its end report is the one every game gives (built by the shared builder), the opponent of the one who resigns wins`, async () => {
    const t = tag(game);
    const [a, b] = [await seat(game, `${t}-A1`), await seat(game, `${t}-B1`)];
    const bb = await bus(game);
    const tickets: string[] = [];
    for (const s of [a, b]) {
      const tk = await bb.createTicket();
      assert.equal(await bb.addPlayer(tk.ticketId, s.id), 'ok');
      await bb.promote(tk.ticketId);
      tickets.push(tk.ticketId);
    }
    assert.ok(await bb.start(tickets), 'started');
    assert.ok(await waitFor(() => !!roomOf(game, a.id) && a.log.some((m) => m.event === 'game:started') && b.log.some((m) => m.event === 'game:started')), 'both players were started');
    const room = roomOf(game, a.id);
    assert.equal(room.players.length, 2);
    const snapshot = room.players.map((p: any) => ({ id: p.id, username: p.username, groupId: p.groupId }));

    b.socket.emit('game:resign', { roomId: room.id, playerId: b.id });
    assert.ok(await waitFor(() => endedFor(room.id).length === 1, 6000), 'game.ended was sent once');
    const data = endedFor(room.id)[0];
    const drops = REPORT_DROPS_THE_RESIGNER.has(game);
    const expected = resultGroups(drops ? snapshot.filter((p: any) => p.id !== b.id) : snapshot, a.id);
    assert.deepEqual(data.result.groups, expected, 'the groups are exactly what the shared builder gives');
    assert.deepEqual(data.result.groups.map((g: any) => [g.id, g.won]), drops ? [[a.id, true]] : [[a.id, true], [b.id, false]]);
    assert.equal(data.result.winnerGroupId, a.id);
    assert.equal(data.result.winner, a.id);
    for (const g of data.result.groups) assert.equal(g.players.length, 1);
  });
}

test('the games that drop the resigner from the report are exactly the ones that use the shared resign handler (so the list above cannot drift)', async () => {
  const fs = await import('node:fs');
  for (const game of SOCKET_GAMES) {
    const src = fs.readFileSync(new URL(`../src/lib/games/${game}/socket-handlers.ts`, import.meta.url), 'utf8');
    const usesShared = /registerBaseHandlers\(/.test(src);
    assert.equal(REPORT_DROPS_THE_RESIGNER.has(game), usesShared, `${game}: shared resign handler = ${usesShared}`);
  }
});
