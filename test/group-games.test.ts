/**
 * One reading of groups across the games: every game has ONE fixed table (GAME_TABLES in shared/game-configs.ts: how many groups, how many players
 * a group), and a match is checked against it when it is handed to the game. The games that play two sides of one player each (tictactoe, connect4,
 * checkers, chess, pool, archery; football has the same table and is checked in parts 1 and 2 only, its realtime engine is not started here) cannot
 * seat a team or a third side; ludo seats 2 to 4 single players (four colours); chkobe whatever its deck can deal; fight-arena is set aside on purpose.
 *
 *   part 1  the tables: every game has one or is on the short list without, a default always lies inside its table, ludo and chkobe are pinned to
 *           their packages, what a tenant can ask for is brought back to the table, and a table that does not fit is named in words;
 *   part 1b the gate in the matchmaker: hosted starts AND queue starts are held to the table, nothing else reaches a game, and nothing that is
 *           played today (chkobe with three or four players, ludo with four, teams of two in chkobe) is refused;
 *   part 2  the REST routes refuse a table that is too big with a clear 422 before anything starts;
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
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Server } from 'socket.io';
import { io as connect, type Socket as ClientSocket } from 'socket.io-client';
import { NextRequest } from 'next/server';
// (loaded in before(): the server reads its environment when it is first imported, and imports run before the lines above)
let cfg: typeof import('../src/lib/games/shared/game-configs');
let resultGroups: typeof import('../src/lib/games/shared/result-groups').resultGroups;
let MM: typeof import('../src/lib/game-engine-multi/GroupMatchmakerV2').GroupMatchmaker;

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

test('every game has its table, or is on the short list of games that have none on purpose', () => {
  const every = Object.keys(cfg.GAME_MATCH_CONFIGS);
  const withTable = Object.keys(cfg.GAME_TABLES);
  // fight-arena is set aside by the owner; subway-runner is one player and has no matchmaking. A NEW game is on neither list until its line is
  // written in GAME_TABLES, and this fails until it is.
  assert.deepEqual(every.filter((g) => !withTable.includes(g)).sort(), ['fight-arena', 'subway-runner']);
  for (const g of withTable) assert.ok(every.includes(g), `${g} has a table but no default`);
});

test('a default always lies inside its game\'s table, and a game that plays one shape aims for exactly that shape', () => {
  for (const [game, t] of Object.entries(cfg.GAME_TABLES)) {
    const c = cfg.getMatchConfig(game as any);
    assert.ok(c.groupMinSize >= t!.groupSize.min && c.groupMaxSize <= t!.groupSize.max, `${game} group size`);
    assert.ok(c.minGroups >= t!.groups.min && c.maxGroups <= t!.groups.max, `${game} groups`);
  }
  for (const game of TWO_SIDES) {
    const c = cfg.getMatchConfig(game as any);
    assert.deepEqual([c.groupMinSize, c.groupMaxSize, c.minGroups, c.maxGroups], [1, 1, 2, 2], game);
  }
});

test('the defaults of the games whose table is wider than their default are what they always were', () => {
  const pick = (g: string) => { const c = cfg.getMatchConfig(g as any); return [c.groupMinSize, c.groupMaxSize, c.minGroups, c.maxGroups]; };
  assert.deepEqual(pick('ludo'), [1, 1, 2, 4]);
  assert.deepEqual(pick('chkobe'), [1, 1, 2, 4], 'private rooms still seat 4');
  assert.deepEqual(pick('fight-arena'), [1, 3, 2, 2]);
});

test('the tables of ludo and chkobe are their real limits, read from their own packages', async () => {
  const { LUDO_COLORS } = await import('@beta-gamer/ludo');
  const { CHKOBE_MAX_HAND, CHKOBE_MAX_PLAYERS, CHKOBE_MIN_PLAYERS } = await import('@beta-gamer/chkobe');
  const ludo = cfg.getGameTable('ludo')!;
  assert.deepEqual(ludo, { groups: { min: 2, max: LUDO_COLORS.length }, groupSize: { min: 1, max: 1 } }, 'one colour per player, four colours');
  const chkobe = cfg.getGameTable('chkobe')!;
  assert.deepEqual(chkobe, { groups: { min: CHKOBE_MIN_PLAYERS, max: CHKOBE_MAX_PLAYERS }, groupSize: { min: 1, max: 1 } }, '2 to 8 players, one to a group');
  assert.equal(CHKOBE_MAX_PLAYERS * CHKOBE_MAX_HAND <= 53, true, 'the biggest table can be dealt the biggest hand: 8 x 6 = 48 of the 53 cards that can be dealt');
});

test('what a tenant asks for is brought back to the table of ludo and chkobe too, and what is played today is left alone', () => {
  const team = cfg.resolveMatchConfig('chkobe' as any, { groupMaxSize: 2, maxGroups: 4, minGroups: 2 });
  assert.deepEqual([team.groupMaxSize, team.maxGroups], [1, 4], 'chkobe seats one player to a group: a team is brought back to one');
  const all = cfg.resolveMatchConfig('chkobe' as any, { groupMaxSize: 8, maxGroups: 8, minGroups: 2 });
  assert.deepEqual([all.groupMaxSize, all.maxGroups], [1, 8], 'up to 8 players');
  const nine = cfg.resolveMatchConfig('chkobe' as any, { maxGroups: 9 });
  assert.equal(nine.maxGroups, 8, 'matchmaking and the table agree on 8');
  assert.equal(cfg.resolveMatchConfig('ludo' as any, undefined).maxGroups, 4);
  assert.equal(cfg.resolveMatchConfig('ludo' as any, { maxGroups: 3 }).maxGroups, 3);
  const five = cfg.resolveMatchConfig('ludo' as any, { maxGroups: 8, groupMaxSize: 3 });
  assert.deepEqual([five.maxGroups, five.groupMaxSize], [4, 1], 'four colours, one player to a colour');
  assert.equal(cfg.resolveMatchConfig('fight-arena' as any, { groupMaxSize: 3 }).groupMaxSize, 3, 'set aside: untouched');
  assert.equal(cfg.resolveMatchConfig('fight-arena' as any, { maxGroups: 8 }).maxGroups, 8, 'set aside: untouched');
});

test('a table that does not fit is named in words a tenant can read; a table that fits is not', () => {
  for (const game of TWO_SIDES) {
    assert.equal(cfg.tableProblem(game, { groups: 2, groupSizes: [1, 1] }), null, game);
    assert.equal(cfg.tableProblem(game, {}), null, 'nothing given, nothing to check');
    assert.match(cfg.tableProblem(game, { groups: 3 })!, new RegExp(`${game} seats 2 sides of 1 player; 3 groups were given`));
    assert.match(cfg.tableProblem(game, { groups: 4 })!, /4 groups were given/);
    assert.match(cfg.tableProblem(game, { groupSizes: [1, 2] })!, /a group of 2 players was given/);
    assert.match(cfg.tableProblem(game, { groups: 1 })!, /1 group was given/, 'too few is a problem too, where the whole table is known');
    assert.equal(cfg.tableProblem(game, { groups: 1 }, 'too-big'), null, 'the routes leave "not enough groups" to the game server, as always (409)');
    assert.ok(cfg.tableProblem(game, { groups: 0 }, 'too-big'), 'no group at all is not a table, even where only too-big is asked');
    assert.ok(cfg.tableProblem(game, { groupSizes: [0] }), 'an empty group is not a group');
  }
  assert.equal(cfg.tableProblem('fight-arena', { groups: 7, groupSizes: [5, 5] }), null, 'a game with no table is not held to one');
});

// A name every object inherits is not a game. A plain-object lookup used to answer for them, so "game=constructor" was treated as a game: the route waited for
// a game server that does not exist and came back 503 (and the "table of constructor" was the Object function, which would have thrown on use).
const INHERITED = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString', '__defineGetter__'];

test('a name every object inherits is not a game: no config, no table, no afk config, and asking about one never throws by accident', () => {
  for (const name of INHERITED) {
    assert.throws(() => cfg.getMatchConfig(name as any), /No MatchConfig registered/, name);
    assert.throws(() => cfg.resolveMatchConfig(name as any, { groupMaxSize: 2 }), /No MatchConfig registered/, name);
    assert.throws(() => cfg.resolveMatchConfig(name as any, undefined), /No MatchConfig registered/, name);
    assert.throws(() => cfg.getAfkConfig(name as any), /No AfkConfig registered/, name);
    assert.equal(cfg.getGameTable(name), undefined, name);
    assert.equal(cfg.tableProblem(name, { groups: 9, groupSizes: [9] }), null, name);
  }
});

// ───────────────────────────── part 1b: the gate in the matchmaker ─────────────────────────────

function fakeNs() {
  const sent: Array<{ to: string; event: string; data: any }> = [];
  const ns = { to: (to: string) => ({ emit: (event: string, data: any) => { sent.push({ to, event, data }); return true; } }) } as any;
  return { sent, ns };
}
const mp = (id: string) => ({ playerId: id, socketId: `sock-${id}`, username: id, rating: 1 });
const tableOf = (...sizes: number[]) => sizes.map((n, i) => ({ id: `g${i}`, players: Array.from({ length: n }, (_, k) => mp(`p${i}_${k}`)), rating: 1, createdAt: 0 }));
const tryStart = (game: string, sizes: number[]) => {
  const { sent, ns } = fakeNs();
  const handed: number[][] = [];
  const mm = new MM((_g: string, groups: any[]) => { handed.push(groups.map((g) => g.players.length)); }, ns);
  mm.startMatch(game, 't1', tableOf(...sizes), cfg.getMatchConfig(game as any));
  return { handed, errors: sent.filter((e) => e.event === 'error'), all: sent };
};

test('gate, hosted starts: every table a game seats is handed over (nothing played today is refused)', () => {
  const fits: Array<[string, number[]]> = [
    ...TWO_SIDES.map((g): [string, number[]] => [g, [1, 1]]),
    ['ludo', [1, 1]], ['ludo', [1, 1, 1]], ['ludo', [1, 1, 1, 1]],
    ['chkobe', [1, 1]], ['chkobe', [1, 1, 1]], ['chkobe', [1, 1, 1, 1]], ['chkobe', [1, 1, 1, 1, 1]], ['chkobe', [1, 1, 1, 1, 1, 1, 1]],
    ['chkobe', [1, 1, 1, 1, 1, 1, 1, 1]],
    ['fight-arena', [3, 3]], ['fight-arena', [2, 2, 2]], ['fight-arena', [1, 1, 1, 1, 1]],
  ];
  for (const [game, sizes] of fits) {
    const r = tryStart(game, sizes);
    assert.deepEqual(r.handed, [sizes], `${game} ${JSON.stringify(sizes)} should be handed over`);
    assert.equal(r.errors.length, 0, `${game} ${JSON.stringify(sizes)}`);
  }
});

test('gate, hosted starts: a table the game does not seat is NOT handed over, and every player is told why', () => {
  const refused: Array<[string, number[]]> = [
    ...TWO_SIDES.flatMap((g): Array<[string, number[]]> => [[g, [1]], [g, [1, 1, 1]], [g, [1, 1, 1, 1]], [g, [2, 2]], [g, [2, 1]], [g, [1, 2]]]),
    ['ludo', [1]], ['ludo', [1, 1, 1, 1, 1]], ['ludo', [2, 1]], ['ludo', [2, 2]],
    ['chkobe', [1]], ['chkobe', [1, 1, 1, 1, 1, 1, 1, 1, 1]], ['chkobe', [2, 2]], ['chkobe', [2, 1, 1]], ['chkobe', [1, 2]], ['chkobe', [9, 1]],
  ];
  for (const [game, sizes] of refused) {
    const r = tryStart(game, sizes);
    const label = `${game} ${JSON.stringify(sizes)}`;
    assert.deepEqual(r.handed, [], `${label} must not reach the game`);
    const players = sizes.reduce((a, b) => a + b, 0);
    assert.equal(r.errors.length, players, `${label}: every one of the ${players} players is told`);
    for (const e of r.errors) {
      assert.equal(e.data.code, 'TABLE_NOT_SUPPORTED', label);
      assert.match(e.data.message, new RegExp(`^${game} seats `), label);
    }
  }
});

test('gate, hosted starts: a refused start leaves the groups in the pool, so the tenant can start again with others', () => {
  const { ns } = fakeNs();
  const handed: number[][] = [];
  const mm = new MM((_g: string, groups: any[]) => { handed.push(groups.map((g) => g.players.length)); }, ns);
  const config = cfg.getMatchConfig('tictactoe' as any);
  const groups = tableOf(1, 1, 1);
  for (const g of groups) mm.submitGroup('tictactoe', 't1', g, config);
  mm.startMatch('tictactoe', 't1', groups, config);
  assert.deepEqual(handed, []);
  assert.equal(mm.getPool('tictactoe', 't1', config).length, 3, 'nothing was taken out of the pool');
  mm.startMatch('tictactoe', 't1', groups.slice(0, 2), config);
  assert.deepEqual(handed, [[1, 1]]);
  assert.equal(mm.getPool('tictactoe', 't1', config).length, 1, 'the two that played left the pool; the third is still there');
});

test('gate, queue starts: the same table check holds when the queue fills a table (it used to be checked on the hosted path only)', async () => {
  // Only a hand-made config can make the queue ask tictactoe for three sides (resolveMatchConfig would bring a tenant's request back), which is
  // why this goes straight to the matchmaker: it is the proof that the queue path itself is held to the table, whatever config it is handed.
  const bad = fakeNs();
  const badHanded: number[][] = [];
  const mmBad = new MM((_g: string, groups: any[]) => { badHanded.push(groups.map((g) => g.players.length)); }, bad.ns);
  const threeSides = { groupMinSize: 1, groupMaxSize: 1, minGroups: 3, maxGroups: 3, groupWaitMs: 1_000, lobbyWaitMs: 1_000 };
  for (const id of ['a', 'b', 'c']) mmBad.joinQueue('tictactoe', 't1', mp(id), threeSides);

  // the control: ludo (2 to 4 single players) with four in the queue is a table it seats, and is handed over
  const ok = fakeNs();
  const okHanded: number[][] = [];
  const mmOk = new MM((_g: string, groups: any[]) => { okHanded.push(groups.map((g) => g.players.length)); }, ok.ns);
  const ludo = { ...cfg.getMatchConfig('ludo' as any), groupWaitMs: 1_000, lobbyWaitMs: 1_000 };
  for (const id of ['w', 'x', 'y', 'z']) mmOk.joinQueue('ludo', 't1', mp(id), ludo);

  // the queue locks a table in for a 3 second countdown before it starts it
  assert.ok(await waitFor(() => okHanded.length === 1 && bad.sent.some((e) => e.event === 'error'), 8000), 'both queues reached their start');
  assert.deepEqual(okHanded, [[1, 1, 1, 1]], 'ludo with four players starts');
  assert.equal(ok.sent.filter((e) => e.event === 'error').length, 0);
  assert.equal(ok.sent.filter((e) => e.event === 'matchmaking:matched').length, 4, 'ludo players are told they were matched');

  assert.deepEqual(badHanded, [], 'three sides never reach tictactoe');
  assert.deepEqual(bad.sent.filter((e) => e.event === 'error').map((e) => e.to).sort(), ['sock-a', 'sock-b', 'sock-c'], 'each of the three is told');
  assert.equal(bad.sent.find((e) => e.event === 'error')!.data.code, 'TABLE_NOT_SUPPORTED');
  assert.equal(bad.sent.filter((e) => e.event === 'matchmaking:matched').length, 0, 'nobody is told they were matched to a game that will not start');
  for (const id of ['a', 'b', 'c']) assert.equal(mmBad.busyReason(id), null, `${id} is not left stuck in the queue`);
});

test('gate, by construction: onMatchFound is called from exactly one place, and that place checks the table first', () => {
  const source = readFileSync(join(__dirname, '..', 'src/lib/game-engine-multi/GroupMatchmakerV2.ts'), 'utf8');
  assert.equal(source.split('this.onMatchFound(').length - 1, 1, 'a second call would be a way to reach a game without the check');
  const handOff = source.slice(source.indexOf('private handOff('));
  assert.match(handOff.slice(0, handOff.indexOf('}\n') + 2), /refuseUnseatable\(game, groups\)[\s\S]*this\.onMatchFound\(/, 'handOff checks, then hands over');
  // the only ways into handOff
  assert.equal(source.split('this.handOff(').length - 1, 2, 'hosted (startMatch) and queue (finishMatch)');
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
  // chkobe seats up to eight single players; ludo seats up to four
  for (const game of ['chkobe', 'ludo']) {
    assert.notEqual((await route('start-match', game, { groupIds: ['a', 'b', 'c'], timeout_ms: 100 })).status, 422, game);
    assert.notEqual((await route('start-match', game, { groupIds: ['a', 'b', 'c', 'd'], timeout_ms: 100 })).status, 422, game);
    assert.notEqual((await route('submit-group', game, { playerIds: ['x'], timeout_ms: 100 })).status, 422, game);
  }
  assert.notEqual((await route('start-match', 'chkobe', { groupIds: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], timeout_ms: 100 })).status, 422, 'chkobe seats eight');
});

test('a name every object inherits is a 400 (unknown game) at the routes, not a wait for a game server and a 503', async () => {
  for (const name of INHERITED) {
    const a = await route('start-match', name, { groupIds: ['a', 'b'], timeout_ms: 100 });
    assert.equal(a.status, 400, 'start-match ' + name);
    const b = await route('submit-group', name, { playerIds: ['x'], timeout_ms: 100 });
    assert.equal(b.status, 400, 'submit-group ' + name);
  }
});

test('chkobe: a team of two is refused at the routes (one player to a group, for now)', async () => {
  const team = await route('submit-group', 'chkobe', { playerIds: ['x', 'y'], timeout_ms: 100 });
  assert.equal(team.status, 422);
  assert.match((await team.json()).error, /chkobe seats 2-8 groups of 1-1 players; a group of 2 players was given/);
});

test('ludo: five sides or a team of two is refused at the routes too (four colours, one player to a colour: its own default)', async () => {
  const five = await route('start-match', 'ludo', { groupIds: ['a', 'b', 'c', 'd', 'e'], timeout_ms: 100 });
  assert.equal(five.status, 422);
  assert.match((await five.json()).error, /ludo seats 2-4 groups of 1-1 players; 5 groups were given/);
  assert.equal((await route('submit-group', 'ludo', { playerIds: ['x', 'y'], timeout_ms: 100 })).status, 422);
  const nine = await route('start-match', 'chkobe', { groupIds: Array.from({ length: 9 }, (_, i) => `g${i}`), timeout_ms: 100 });
  assert.equal(nine.status, 422, 'chkobe: more sides than the deck has players');
});

test('two groups of one go through the gate (the route asks the game; nobody answers here)', async () => {
  for (const game of TWO_SIDES) {
    assert.notEqual((await route('start-match', game, { groupIds: ['a', 'b'], timeout_ms: 100 })).status, 422, game);
    // one group is "not enough groups": the game server has always answered that with a 409, not the table refusal
    assert.notEqual((await route('start-match', game, { groupIds: ['a'], timeout_ms: 100 })).status, 422, game + ' (too few is not a table refusal at the route)');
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
  MM = (await import('../src/lib/game-engine-multi/GroupMatchmakerV2')).GroupMatchmaker;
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
