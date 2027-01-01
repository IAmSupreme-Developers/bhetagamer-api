/**
 * The end report of a match speaks in SIDES (groups), for any game and any shape of table: one group per side, a team wins or loses as a whole,
 * and a place belongs to a side. Part 1 checks the general rule on its own over every shape from 1v1 up to 2v2v2v2 and 3v3v3 (the rule does not
 * know about a game); part 2 plays real chkobe matches to the end over real sockets (2v2, 1v1, 1v1v1v1, 2+1+1) and reads the `game.ended` hook.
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
// (loaded in before(): the server reads its environment when it is first imported, and imports run before the lines above)
let resultGroups: typeof import('../src/lib/games/shared/session').resultGroups;
let resolvePlacesPaid: typeof import('../src/lib/games/chkobe/places').resolvePlacesPaid;

/* eslint-disable @typescript-eslint/no-explicit-any */

// ───────────────────────────── part 1: the rule on its own ─────────────────────────────

type P = { id: string; username: string; groupId?: string };

/** The way it was before (one group per player): what a table of singles must still produce, exactly. */
function oldResultGroups(players: ReadonlyArray<P>, winner: string | undefined, places?: ReadonlyArray<string>) {
  return players.map((p) => {
    const group: any = { id: p.id, players: [{ id: p.id, displayName: p.username }], won: winner ? p.id === winner : false };
    const at = places ? places.indexOf(p.id) : -1;
    if (at !== -1) group.place = at + 1;
    return group;
  });
}

/** A table of the given side sizes: `[2, 2]` is two teams of two. A side of one player is stamped with a group id too, as the server does. */
function table(shape: number[]): { players: P[]; sides: string[][] } {
  const players: P[] = [];
  const sides: string[][] = [];
  shape.forEach((size, s) => {
    const ids: string[] = [];
    for (let k = 0; k < size; k++) {
      const id = `${'abcdefgh'[s]}${k + 1}`;
      ids.push(id);
      players.push({ id, username: id.toUpperCase(), groupId: `g_${s}` });
    }
    sides.push(ids);
  });
  return { players, sides };
}

/** Every way to split up to `max` players into 2 to `maxSides` sides of 1 to `maxSize`, sides in any order. */
function shapes(max: number, maxSides: number, maxSize: number): number[][] {
  const out: number[][] = [];
  const go = (cur: number[]) => {
    if (cur.length >= 2) out.push(cur.slice());
    if (cur.length === maxSides) return;
    for (let size = 1; size <= maxSize; size++) {
      if (cur.reduce((a, b) => a + b, 0) + size <= max) { cur.push(size); go(cur); cur.pop(); }
    }
  };
  go([]);
  return out;
}

const ALL_SHAPES = shapes(9, 4, 3);

test('the shapes cover 1v1, 1v1v1v1, 2v2, 2v1v1, 2v2v2v2 and 3v3v3', () => {
  const has = (s: number[]) => ALL_SHAPES.some((x) => x.join() === s.join());
  for (const s of [[1, 1], [1, 1, 1, 1], [2, 2], [2, 1, 1], [2, 2, 2, 2], [3, 3, 3], [3, 1]]) assert.ok(has(s), s.join('v'));
  assert.ok(ALL_SHAPES.length > 60, `${ALL_SHAPES.length} shapes`);
});

test('every shape: every player is in exactly one group, and the group count is the side count', () => {
  for (const shape of ALL_SHAPES) {
    const { players } = table(shape);
    const g = resultGroups(players, undefined);
    assert.equal(g.length, shape.length, shape.join('v'));
    assert.deepEqual(g.map((x) => x.players.length), shape, shape.join('v'));
    assert.deepEqual(g.flatMap((x) => x.players.map((p) => p.id)).sort(), players.map((p) => p.id).sort(), shape.join('v'));
  }
});

test('every shape, every possible winner: exactly the winner\'s whole side won, no matter which member won', () => {
  for (const shape of ALL_SHAPES) {
    const { players, sides } = table(shape);
    for (const w of players) {
      const g = resultGroups(players, w.id);
      const won = g.filter((x) => x.won);
      assert.equal(won.length, 1, `${shape.join('v')} winner ${w.id}`);
      assert.deepEqual(won[0]!.players.map((p) => p.id), sides.find((s) => s.includes(w.id)), `${shape.join('v')} winner ${w.id}`);
    }
  }
});

test('no winner (a draw, a cancelled match): nobody won', () => {
  for (const shape of ALL_SHAPES) assert.ok(resultGroups(table(shape).players, undefined).every((x) => !x.won));
});

test('a side of one is named by its player (as it always was), a team by its group id', () => {
  const { players } = table([2, 1, 1, 2]);
  const g = resultGroups(players, 'a1');
  assert.deepEqual(g.map((x) => x.id), ['g_0', 'b1', 'c1', 'g_3']);
});

test('places: a team listed member after member takes ONE place; the sides are numbered 1, 2, 3 in the order they first appear (c, then a, then d)', () => {
  const { players } = table([2, 2, 2, 2]);
  const g = resultGroups(players, 'c1', ['c1', 'c2', 'a2', 'd1', 'a1']);
  assert.deepEqual(g.map((x) => [x.id, x.place]), [['g_0', 2], ['g_1', undefined], ['g_2', 1], ['g_3', 3]]);
  assert.equal(g.find((x) => x.id === 'g_2')!.won, true);
});

test('places: dense and unique over every shape and every order the sides can finish in', () => {
  for (const shape of ALL_SHAPES) {
    const { players, sides } = table(shape);
    const n = shape.length;
    // a few orders of the sides: as seated, reversed, and rotated; every member of a side listed together, and also interleaved
    const orders = [sides.map((_, i) => i), sides.map((_, i) => n - 1 - i), sides.map((_, i) => (i + 1) % n)];
    for (const order of orders) {
      for (const how of ['together', 'interleaved']) {
        const list: string[] = [];
        if (how === 'together') for (const s of order) list.push(...sides[s]!);
        else for (let k = 0; k < 3; k++) for (const s of order) if (sides[s]![k]) list.push(sides[s]![k]!);
        // a side's place is the order its FIRST member appears in, so work the expectation out from the list independently
        const seen: number[] = [];
        for (const id of list) { const s = sides.findIndex((x) => x.includes(id)); if (!seen.includes(s)) seen.push(s); }
        const g = resultGroups(players, list[0], list);
        g.forEach((x, s) => assert.equal(x.place, seen.indexOf(s) + 1, `${shape.join('v')} ${how} ${order.join('')}`));
        assert.deepEqual(g.map((x) => x.place).sort(), seen.map((_, i) => i + 1).sort(), 'dense 1..n, each once');
      }
    }
  }
});

test('places: only the sides that took a place have one', () => {
  const { players } = table([1, 1, 1, 1]);
  const g = resultGroups(players, 'a1', ['a1', 'b1']);
  assert.deepEqual(g.map((x) => x.place), [1, 2, undefined, undefined]);
  assert.equal('place' in g[2]!, false);
});

test('someone who took a place and left still uses it up: the ones after do not move up', () => {
  const { players } = table([1, 1, 1]);
  const present = players.filter((p) => p.id !== 'a1'); // a1 finished first and has left the room
  const g = resultGroups(present, 'a1', ['a1', 'b1', 'c1']);
  assert.deepEqual(g.map((x) => [x.id, x.place, x.won]), [['b1', 2, false], ['c1', 3, false]]);
});

test('a table of singles gives exactly what it gave before, for every size, winner and list of places (also with ids that are not at the table)', () => {
  let checked = 0;
  for (let n = 2; n <= 6; n++) {
    const plain: P[] = Array.from({ length: n }, (_, i) => ({ id: `p${i}`, username: `U${i}` }));
    const stamped: P[] = plain.map((p, i) => ({ ...p, groupId: `g_${i}` })); // the server stamps singles with a group id too
    const ids = [...plain.map((p) => p.id), 'ghost'];
    const lists: Array<string[] | undefined> = [undefined, [], ...ids.map((i) => [i]), ...ids.flatMap((i) => ids.filter((j) => j !== i).map((j) => [i, j])), ids.slice(0, 3), [...ids].reverse().slice(0, 4)];
    for (const list of lists) {
      for (const winner of [undefined, ...ids]) {
        for (const players of [plain, stamped]) {
          const a = JSON.parse(JSON.stringify(resultGroups(players, winner, list)));
          const b = JSON.parse(JSON.stringify(oldResultGroups(players, winner, list)));
          assert.deepEqual(a, b, `n=${n} winner=${winner} list=${JSON.stringify(list)}`);
          checked++;
        }
      }
    }
  }
  assert.ok(checked > 1500, `${checked} cases`);
});

test('the input is not changed', () => {
  const { players } = table([2, 2]);
  const frozen = players.map((p) => Object.freeze({ ...p }));
  const places = Object.freeze(['a1', 'a2']) as unknown as string[];
  assert.doesNotThrow(() => resultGroups(Object.freeze(frozen) as any, 'a1', places));
});

test('places are counted over SIDES: 2v2 can decide one place, 2v1v1 two, 1v1v1v1 three, and a tenant asking for more gets the default', () => {
  const rules = (n: number) => ({ placesPaid: n });
  assert.equal(resolvePlacesPaid(rules(1), 2), 1);
  assert.equal(resolvePlacesPaid(rules(2), 2), undefined, '2v2 has two sides: a second place is the last one, left over');
  assert.equal(resolvePlacesPaid(rules(2), 3), 2);
  assert.equal(resolvePlacesPaid(rules(3), 3), undefined);
  assert.equal(resolvePlacesPaid(rules(3), 4), 3);
  assert.equal(resolvePlacesPaid(rules(0), 4), undefined);
  assert.equal(resolvePlacesPaid(rules(1.5), 4), undefined);
  assert.equal(resolvePlacesPaid(undefined, 4), undefined);
});

// ───────────────────────────── part 2: real matches, real sockets ─────────────────────────────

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
  resultGroups = (await import('../src/lib/games/shared/session')).resultGroups;
  resolvePlacesPaid = (await import('../src/lib/games/chkobe/places')).resolvePlacesPaid;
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

/** `shape` = the size of each side, e.g. [2, 2]; every side is one hosted ticket. `placesPaid` rides in every player's session as the tenant would set it. */
async function match(tag: string, shape: number[], placesPaid?: number, moreRules?: Record<string, unknown>) {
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
    for (let k = 0; k < shape[s]!; k++) {
      const id = `${tag}-${'ABCDEFGH'[s]}${k + 1}`;
      const { session, tokens } = await service.createSession(owner.getOwnerTenant(), 'chkobe', [{ id, displayName: id }], 'live', 'private', 'live', undefined, undefined, placesPaid || moreRules ? { ...(placesPaid ? { placesPaid } : {}), ...(moreRules ?? {}) } : undefined);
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
  assert.ok(await call<any>('hosted:start_match_request', { groupIds: tickets }), 'the match started');
  const g = await all[0]!.next('game:started', 8000);
  const by = new Map(all.map((c) => [c.playerId, c]));
  const room = () => gsm.getRoom(g.roomId) as any;
  return { sides, all, by, room, roomId: g.roomId as string, rules: g.rules as { placesPaid?: number } };
}
type Match = Awaited<ReturnType<typeof match>>;

const onTurn = (m: Match) => { const t = m.room().gameData.gameState; return t.players[t.currentTurn].id as string; };
const ended = (m: Match) => hooks.filter((h) => h.event === 'game.ended' && h.body.data.matchId === m.roomId).map((h) => h.body.data);
async function waitFor(check: () => boolean, ms = 4000) { const t = Date.now(); while (!check() && Date.now() - t < ms) await sleep(25); return check(); }

/**
 * The player on turn empties their hand: their hand is set to one card that fits the top card, then the real `chkobe:play` is sent. Returns who it was.
 * (Everything after that is the server's own: the engine finishes the player, the handler ends or carries on, the hook is sent.)
 */
async function finishOnTurn(m: Match, who = onTurn(m)) {
  const gd = m.room().gameData;
  const state = gd.engine.getState();
  const me = state.players.find((p: any) => p.id === who);
  const top = state.discardPile[state.discardPile.length - 1];
  const card = { id: `test-5-${top.suit}-${who}`, rank: '5', suit: top.suit, isJoker: false };
  me.hand = [card];
  const c = m.by.get(who)!;
  const since = Date.now();
  c.emit('chkobe:play', { roomId: m.roomId, playerId: who, cardId: card.id });
  await c.next('chkobe:move', 3000, since);
  return who;
}

const shapeOf = (groups: any[]) => groups.map((g) => g.players.map((p: any) => p.id));

test('2v2 played to the end: both sides are reported as teams, the winning team won as a whole and holds place 1', async () => {
  const m = await match('gr1', [2, 2]);
  const [[a1, a2], [b1, b2]] = m.sides.map((s) => s.map((c) => c.playerId));
  const who = await finishOnTurn(m);
  assert.ok(await waitFor(() => ended(m).length === 1), 'game.ended was sent');
  const data = ended(m)[0];
  const groups = data.result.groups;
  assert.equal(groups.length, 2, 'two sides, not four players');
  const winners = groups.filter((g: any) => g.won);
  assert.equal(winners.length, 1);
  const winSide = [a1, a2].includes(who) ? [a1, a2] : [b1, b2];
  assert.deepEqual(winners[0].players.map((p: any) => p.id).sort(), [...winSide].sort(), 'the whole winning team is in the winning group');
  assert.equal(winners[0].place, 1);
  const losers = groups.filter((g: any) => !g.won);
  assert.equal(losers.length, 1);
  assert.equal('place' in losers[0], false, 'the losing team has no place');
  assert.equal(losers[0].players.length, 2);
  assert.equal(data.result.winnerGroupId, winners[0].id, 'the winning side is named by its group id');
  assert.ok(winSide.includes(data.result.winner), 'the legacy winner field is still one player of the winning team');
  assert.match(String(winners[0].id), /^g_\d+$/);
});

test('2v2 where the SECOND member of a team empties their hand: still the whole team that wins, and one place', async () => {
  const m = await match('gr2', [2, 2]);
  // hand the turn to the SECOND listed member of the second team, so the finisher is not the first name in their team
  const side = m.sides[1]!;
  const who = side[1]!.playerId;
  const state = m.room().gameData.engine.getState();
  const seat = state.players.findIndex((p: any) => p.id === who);
  state.currentTurn = seat;
  m.room().currentTurn = seat;
  assert.equal(onTurn(m), who);
  await finishOnTurn(m, who);
  assert.ok(await waitFor(() => ended(m).length === 1));
  const groups = ended(m)[0].result.groups;
  const won = groups.filter((g: any) => g.won);
  assert.equal(won.length, 1);
  assert.deepEqual(won[0].players.map((p: any) => p.id).sort(), side.map((c) => c.playerId).sort(), 'the whole team won');
  assert.equal(won[0].place, 1);
  assert.deepEqual(groups.map((g: any) => g.place).filter((x: any) => x !== undefined), [1], 'one place in all');
  assert.ok(side.some((c) => c.playerId === ended(m)[0].result.winner), 'the winner field is a member of that team');
});

test('1v1: unchanged, each side is its player, the winner is place 1', async () => {
  const m = await match('gr3', [1, 1]);
  const [a, b] = m.sides.map((s) => s[0]!.playerId);
  const who = await finishOnTurn(m);
  assert.ok(await waitFor(() => ended(m).length === 1));
  const data = ended(m)[0];
  assert.deepEqual(data.result.groups.map((g: any) => g.id), [a, b]);
  assert.deepEqual(shapeOf(data.result.groups), [[a], [b]]);
  assert.equal(data.result.groups.find((g: any) => g.won).id, who);
  assert.equal(data.result.winnerGroupId, who);
  assert.equal(data.result.groups.find((g: any) => g.id === who).place, 1);
});

test('1v1v1v1 with three places paid: the match plays on past the first finisher and reports places 1, 2, 3 and 4, each a single player', async () => {
  const m = await match('gr4', [1, 1, 1, 1], 3);
  assert.equal(m.rules.placesPaid, 3);
  const order: string[] = [];
  order.push(await finishOnTurn(m));
  assert.equal(ended(m).length, 0, 'three places paid: the first finisher does not end it');
  for (let i = 0; i < 2; i++) {
    const who = onTurn(m);
    assert.ok(!order.includes(who), 'the turn goes to someone still playing');
    order.push(await finishOnTurn(m, who));
    if (i === 0) assert.equal(ended(m).length, 0, 'two finishers of three paid places: still on');
  }
  assert.ok(await waitFor(() => ended(m).length === 1, 6000), `ended after ${order.length} finishers`);
  const groups = ended(m)[0].result.groups;
  assert.equal(groups.length, 4);
  assert.deepEqual(groups.map((g: any) => g.players.length), [1, 1, 1, 1]);
  const placed = groups.filter((g: any) => g.place !== undefined).sort((a: any, b: any) => a.place - b.place);
  assert.deepEqual(placed.map((g: any) => g.place), [1, 2, 3, 4]);
  assert.equal(placed[0].id, order[0]);
  assert.equal(placed[0].won, true);
  assert.equal(groups.filter((g: any) => g.won).length, 1);
});

test('2 + 1 + 1: three sides; the team that finishes wins as a whole with place 1, and the singles have none (a team table decides one place)', async () => {
  const m = await match('gr5', [2, 1, 1], 2); // 3 sides can ask for 2 places; with a team at the table the engine decides only the first
  assert.equal(m.rules.placesPaid, 2, 'three sides can decide two places, so the request is taken (the rules the players are sent say so)');
  const who = await finishOnTurn(m);
  assert.ok(await waitFor(() => ended(m).length === 1, 5000), 'the first finisher ended it');
  const groups = ended(m)[0].result.groups;
  assert.equal(groups.length, 3);
  assert.deepEqual(groups.map((g: any) => g.players.length).sort(), [1, 1, 2]);
  const won = groups.filter((g: any) => g.won);
  assert.equal(won.length, 1);
  assert.ok(won[0].players.some((p: any) => p.id === who));
  assert.equal(won[0].place, 1);
  assert.equal(groups.filter((g: any) => g.place !== undefined).length, 1);
});

test('2v2 where the tenant asks for 2 places: two sides can only decide one, so it is the ordinary first-place match', async () => {
  const m = await match('gr6', [2, 2], 2);
  assert.equal('placesPaid' in m.rules, false, 'two sides (four players) cannot ask for a second place: the request is not taken');
  await finishOnTurn(m);
  assert.ok(await waitFor(() => ended(m).length === 1, 5000));
  const groups = ended(m)[0].result.groups;
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((g: any) => g.place).filter((x: any) => x !== undefined), [1]);
});

// ── bigger tables: the deck decides how many cards each player gets, and any shape of table starts ──

const handsDealt = async (m: Match) => Promise.all(m.all.map(async (c) => (await c.next('game:started', 8000)).hand.length as number));

test('2v2v2v2 (eight players) starts over real sockets: four sides, six cards each, and the rules the players are sent say 6', async () => {
  const m = await match('gr7', [2, 2, 2, 2]);
  assert.equal(m.room().players.length, 8);
  assert.equal(gsm.groupsRemaining(m.roomId), 4);
  assert.deepEqual(await handsDealt(m), [6, 6, 6, 6, 6, 6, 6, 6]);
  assert.equal(m.rules.placesPaid, undefined);
  for (const c of m.all) assert.equal((await c.next('game:started')).rules.initialHandSize, 6);
  // played to the end: four sides reported, the winning team whole, one place
  const who = await finishOnTurn(m);
  assert.ok(await waitFor(() => ended(m).length === 1));
  const groups = ended(m)[0].result.groups;
  assert.equal(groups.length, 4);
  assert.deepEqual(groups.map((g: any) => g.players.length), [2, 2, 2, 2]);
  const won = groups.filter((g: any) => g.won);
  assert.equal(won.length, 1);
  assert.ok(won[0].players.some((p: any) => p.id === who));
  assert.equal(won[0].place, 1);
});

test('1v1v1v1 is dealt 6 each (the most anyone is dealt), and the rules the players are sent say 6', async () => {
  const m = await match('gr8', [1, 1, 1, 1]);
  assert.deepEqual(await handsDealt(m), [6, 6, 6, 6]);
  for (const c of m.all) assert.equal((await c.next('game:started')).rules.initialHandSize, 6);
});

test('a tenant can ask for a smaller hand (4), and is brought back to 6 when it asks for more (9): over real sockets, in the rules the players are sent', async () => {
  const small = await match('gr8a', [1, 1, 1], undefined, { initialHandSize: 4 });
  assert.deepEqual(await handsDealt(small), [4, 4, 4]);
  for (const c of small.all) assert.equal((await c.next('game:started')).rules.initialHandSize, 4);
  const big = await match('gr8b', [1, 1], undefined, { initialHandSize: 9 });
  assert.deepEqual(await handsDealt(big), [6, 6], 'asked for 9, dealt 6');
  for (const c of big.all) assert.equal((await c.next('game:started')).rules.initialHandSize, 6);
});

test('eight singles (1v1v1v1v1v1v1v1): six each, and with places paid the match plays on past the first finisher', async () => {
  const m = await match('gr9', [1, 1, 1, 1, 1, 1, 1, 1], 3);
  assert.deepEqual(await handsDealt(m), [6, 6, 6, 6, 6, 6, 6, 6]);
  assert.equal(m.rules.placesPaid, 3);
  const order: string[] = [];
  for (let i = 0; i < 3; i++) {
    const who = onTurn(m);
    assert.ok(!order.includes(who));
    order.push(await finishOnTurn(m, who));
    if (i < 2) assert.equal(ended(m).length, 0, `${i + 1} of 3 places decided: still on`);
  }
  assert.ok(await waitFor(() => ended(m).length === 1, 6000));
  const groups = ended(m)[0].result.groups;
  assert.equal(groups.length, 8);
  const placed = groups.filter((g: any) => g.place !== undefined).sort((a: any, b: any) => a.place - b.place);
  assert.deepEqual(placed.map((g: any) => g.id).slice(0, 3), order, 'the first three places are the finishing order');
});
