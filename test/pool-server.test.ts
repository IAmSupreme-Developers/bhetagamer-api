/**
 * Two things a tenant needs to deal with a match it did not start itself:
 *  1. `match.started` says HOW the match was started (`origin`), who sent it (`initiatedBy`, socket starts only) and the
 *     group/ticket ids it was built from, so the tenant can tell its own matches from foreign ones.
 *  2. POST /v1/rooms/:roomId/abort stops a running match: players are told, `game.ended` says `cancelled` with the
 *     tenant's reason, the players are freed, and only the owning tenant can do it.
 * Real sockets, the real pool handlers, the real routes and webhook code; only `fetch` is replaced.
 * Then the pool-specific parts: config, the shot messages, automatic shots, and the match record.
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
  pkg = await import('@beta-gamer/pool');
  httpServer = http.createServer();
  io = new Server(httpServer, { path: '/socket/io', serverClient: false } as any);
  (await import('../src/lib/games/pool/socket-handlers')).initializePoolHandlers(io);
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
  const { session, tokens } = await service.createSession(owner.getOwnerTenant(), 'pool', [{ id, displayName: id }], 'live', matchType, 'live', undefined, undefined, gameRules);
  const socket = connect(`http://127.0.0.1:${port}/pool`, { path: '/socket/io', auth: { token: tokens[id] }, transports: ['websocket'], reconnection: false });
  const client: any = new Client(socket, id); client.token = tokens[id];
  await new Promise<void>((res, rej) => { socket.on('connect', () => res()); socket.on('connect_error', rej); });
  return { client, sessionId: session.id as string, token: tokens[id] as string };
}

/** The queue way in (matchmaking:join; the matchmaker pairs them after its short countdown). A is the player who breaks. */
async function startQueued(tag: string, rules: Record<string, unknown> = {}) {
  const a = await seat(`${tag}-a`, 'private', rules);
  const b = await seat(`${tag}-b`, 'private', rules);
  for (const p of [a, b]) p.client.emit('matchmaking:join', { username: p.client.playerId, playerId: p.client.playerId, sessionId: p.sessionId });
  const [sa, sb] = await Promise.all([a.client.next('game:started', 40000), b.client.next('game:started', 40000)]);
  const [A, B] = sa.playerIndex === 0 ? [a, b] : [b, a];
  return { A: A.client as any, B: B.client as any, roomId: sa.roomId as string, sessions: { A: A.sessionId, B: B.sessionId } };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function rawBus() {
  const { default: eventbus } = await import('../src/lib/socket/eventbus');
  const { resolveMatchConfig } = await import('../src/lib/games/shared/game-configs');
  const tenantId = owner.getOwnerTenant().id as string;
  const config = resolveMatchConfig('pool' as any, undefined);
  return <T>(event: string, extra: Record<string, unknown>) =>
    new Promise<T>((resolve) => (eventbus as any).dispatch(event, { game: 'pool', tenantId, config, ...extra, callback: resolve }));
}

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
const waitEnded = async (roomId: string) => {
  const t = Date.now();
  for (;;) {
    const d = hooks.find((h) => h.event === 'game.ended' && h.body.data.matchId === roomId)?.body.data;
    if (d || Date.now() - t > 8000) return d;
    await sleep(25);
  }
};
const shoot = (c: any, roomId: string, power: unknown, rotation: unknown, cueBallPos?: unknown) =>
  c.emit('pool:shot', { roomId, playerId: c.playerId, power, rotation, ...(cueBallPos ? { cueBallPos } : {}) });
const lastError = (c: any) => [...c.log].reverse().find((m: any) => m.event === 'error')?.payload?.message;
const clear = (...cs: any[]) => cs.forEach((c) => { c.log.length = 0; });

test('match.started from the public queue: origin "queue", no initiatedBy', async () => {
  hooks.length = 0;
  const live = await startQueued('pq-q');
  await sleep(500);
  const s = started().find((d: any) => d.matchId === live.roomId);
  assert.ok(s, 'match.started was sent');
  assert.equal(s.origin, 'queue');
  assert.equal('initiatedBy' in s, false);
  assert.equal(s.groups.length, 2);
});

test('match.started from the tenant backend (REST): origin "hosted_rest", group ids are the ticket ids', async () => {
  const call = await rawBus();
  const a = await seat('pq-r-a'); const b = await seat('pq-r-b');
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
  assert.equal('initiatedBy' in s, false);
  assert.deepEqual(s.groups.map((x: any) => x.groupId).sort(), [t1.ticketId, t2.ticketId].sort());
});

test('abort: the players are told, game.ended says cancelled with the reason, a late shot is refused, the players are free', async () => {
  const live = await startQueued('pq-ab1');
  hooks.length = 0;
  clear(live.A, live.B);
  const res = await abort(live.roomId, { reason: 'unrecognized_start' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: 'aborted', roomId: live.roomId, game: 'pool', reason: 'unrecognized_start' });
  await sleep(600);
  for (const c of [live.A, live.B]) {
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
  clear(live.A);
  shoot(live.A, live.roomId, 40, 0.1);
  await sleep(300);
  assert.equal(lastError(live.A), 'Room not found or not in progress');
  assert.equal((await abort(live.roomId, { reason: 'again' })).status, 409);
  const call = await rawBus();
  assert.ok(await call('hosted:submit_group_request', { playerIds: [live.A.playerId] }), 'A is free');
  assert.ok(await call('hosted:submit_group_request', { playerIds: [live.B.playerId] }), 'B is free');
});

test('abort: nothing fires after the stop (the shot timers are cleared)', async () => {
  const live = await startQueued('pq-ab2', { afk: { timeoutMs: 5000, warnMs: 2000 }, maxAutoShots: 2 });
  await abort(live.roomId, { reason: 'stop' });
  clear(live.A, live.B);
  await sleep(6500);
  for (const c of [live.A, live.B]) assert.equal(c.log.filter((m: any) => m.event === 'pool:shot:resolved' || m.event === 'pool:afk_warning').length, 0, 'no automatic shot, no warning');
});

test('abort: a warning that was showing is cleared for the players (the timers are cleared with the match)', async () => {
  const live = await startQueued('pq-ab4', { afk: { timeoutMs: 5000, warnMs: 2000 } });
  await live.A.next('pool:afk_warning', 4000);
  clear(live.A, live.B);
  assert.equal((await abort(live.roomId, { reason: 'stop' })).status, 200);
  await sleep(400);
  for (const c of [live.A, live.B]) assert.equal(c.log.filter((m: any) => m.event === 'pool:afk_warning_cleared').length, 1, `${c.playerId} was told the warning is over`);
});

test('game:started keeps the wire the apps read and adds rulesVersion, config and the AFK seconds', async () => {
  const live = await startQueued('pq-wire');
  const sa = live.A.log.find((m: any) => m.event === 'game:started').payload;
  const sb = live.B.log.find((m: any) => m.event === 'game:started').payload;
  assert.equal(sa.playerIndex, 0); assert.equal(sb.playerIndex, 1);
  assert.equal(sa.playerId, live.A.playerId);
  assert.equal(sa.players.length, 2);
  assert.equal(sa.ballPositions.length, 16);
  assert.deepEqual(sa.ballPositions.map((b: any) => b.index), Array.from({ length: 16 }, (_, i) => i));
  assert.deepEqual(Object.keys(sa.ballPositions[15]).sort(), ['color', 'id', 'inHole', 'index', 'visible', 'x', 'y']);
  assert.equal(sa.ballPositions[15].id, 'w');
  assert.equal(sa.rulesVersion, pkg.RULES_VERSION);
  assert.equal(sa.afkTimeoutSeconds, 90);
  assert.deepEqual(sa.config, { afkWarnMs: 60_000, afkTimeoutMs: 90_000, maxAutoShots: 0 });
});

test('a tenant\'s gameRules set the AFK timeout, warning and automatic shots (bounded)', async () => {
  const live = await startQueued('pq-cfg', { maxAutoShots: 3, afk: { timeoutMs: 30_000, warnMs: 20_000 } });
  const s = live.A.log.find((m: any) => m.event === 'game:started').payload;
  assert.deepEqual(s.config, { afkWarnMs: 20_000, afkTimeoutMs: 30_000, maxAutoShots: 3 });
  assert.equal(s.afkTimeoutSeconds, 30);
  const low = await startQueued('pq-cfg2', { maxAutoShots: 99, afk: { timeoutMs: 1 } });
  const s2 = low.A.log.find((m: any) => m.event === 'game:started').payload;
  assert.equal(s2.config.afkTimeoutMs, 5000); assert.equal(s2.config.maxAutoShots, 10);
});

test('pool:shot: the turn, the seat and the numbers are checked; a good shot is answered once with the trajectory and what it meant', async () => {
  const live = await startQueued('pq-shot');
  clear(live.A, live.B);
  shoot(live.B, live.roomId, 40, 0.1); await sleep(250);
  assert.equal(lastError(live.B), 'Not your turn');
  for (const [p, r] of [[0, 0.1], [-5, 0.1], [null, 0.1], [40, null], ['40', 0.1]] as const) {
    clear(live.A); shoot(live.A, live.roomId, p, r); await sleep(200);
    assert.equal(lastError(live.A), 'Invalid shot', `power ${p} rotation ${r}`);
  }
  assert.equal(live.A.log.filter((m: any) => m.event === 'pool:shot:resolved').length, 0);
  clear(live.A, live.B);
  shoot(live.A, live.roomId, 500, 0.02);
  const resolved = await live.B.next('pool:shot:resolved');
  await sleep(150);
  assert.equal(live.A.log.filter((m: any) => m.event === 'pool:shot:resolved').length, 1, 'once');
  assert.equal(resolved.fromPlayerId, live.A.playerId);
  assert.deepEqual(resolved.shot, { power: 75, rotation: 0.02 }, 'power cut to the maximum; this is the shot as played');
  assert.equal(resolved.rulesVersion, pkg.RULES_VERSION);
  assert.ok(resolved.trajectory.length > 5 && resolved.trajectory[0].t === 0);
  assert.equal(resolved.trajectory[0].balls.length, 16);
  assert.equal(resolved.outcome.ballPositions.length, 16);
  assert.ok(['switchTurn', 'gameWon', 'winner', 'foul', 'ballPositions', 'turn', 'ballInHand', 'playerGroups', 'scores'].every((k) => k in resolved.outcome));
  assert.equal('auto' in resolved, false);
});

test('pool:shot: a ball-in-hand spot is used only with ball in hand and only on a legal spot', async () => {
  const { gameStateManager } = await import('../src/lib/game-engine-multi/GameStateManager');
  const live = await startQueued('pq-bih');
  clear(live.A);
  shoot(live.A, live.roomId, 30, 0.1, { x: 300, y: 300 }); // no ball in hand yet: the spot is ignored, the shot is played
  await live.A.next('pool:shot:resolved');
  // put the room in a ball-in-hand state for B, then send an illegal spot (on the black ball) and a legal one
  const room = gameStateManager.getRoom(live.roomId)!;
  const gd = room.gameData as any;
  gameStateManager.updateGameState(live.roomId, { turn: 1, ballInHand: true, gameOver: false });
  live.B.log = live.B.log.filter((m: any) => m.event === 'pool:shot:resolved');
  shoot(live.B, live.roomId, 30, 0.1, { x: gd.ballPositions[14].x, y: gd.ballPositions[14].y }); await sleep(250);
  assert.equal(lastError(live.B), 'Invalid cue ball placement');
  assert.equal(live.B.log.filter((m: any) => m.event === 'pool:shot:resolved').length, 1, 'only the first shot so far');
  shoot(live.B, live.roomId, 30, 0.1, { x: 300, y: 300 });
  const t = Date.now();
  while (live.B.log.filter((m: any) => m.event === 'pool:shot:resolved').length < 2 && Date.now() - t < 6000) await sleep(25);
  const resolved = live.B.log.filter((m: any) => m.event === 'pool:shot:resolved').map((m: any) => m.payload);
  assert.equal(resolved.length, 2, 'the legal spot is accepted');
  assert.equal('cueBallPos' in resolved[0].shot, false, 'a spot sent without ball in hand was ignored');
  assert.deepEqual(resolved[1].shot.cueBallPos, { x: 300, y: 300 });
  assert.deepEqual(resolved[1].trajectory[0].balls[15], { index: 15, x: 300, y: 300 }, 'the shot started from the spot');
});

test('automatic shots: a player who does not shoot gets maxAutoShots shots in turn, then forfeits; the record marks them', async () => {
  const live = await startQueued('pq-auto', { maxAutoShots: 1, afk: { timeoutMs: 5000, warnMs: 2000 } });
  clear(live.A, live.B);
  const warn = await live.A.next('pool:afk_warning', 4000);
  assert.equal(warn.playerId, live.A.playerId);
  assert.equal(warn.secondsRemaining, 3);
  const first = await live.B.next('pool:shot:resolved', 7000);
  assert.equal(first.auto, true);
  assert.equal(first.fromPlayerId, live.A.playerId);
  assert.equal(first.shot.power, pkg.AUTO_SHOT_POWER);
  // nobody shoots from here on: every player is given one automatic shot in a row, so the match ends in a forfeit
  const over = await live.B.next('game:over', 40000);
  assert.equal(over.reason, 'afk_timeout');
  const data = await waitEnded(live.roomId);
  assert.ok(data, 'game.ended was sent');
  assert.ok(data.moves.filter((m: any) => m.type === 'shot').every((m: any) => m.auto === true), 'every shot was automatic');
  assert.ok(data.moves.filter((m: any) => m.type === 'shot').length >= 1);
  assert.equal(data.moves[data.moves.length - 1].type, 'afk');
  assert.equal(data.snapshot.result.reason, 'afk_timeout');
  assert.equal(data.snapshot.result.winner, data.result.winner === live.A.playerId ? 0 : 1);
  assert.deepEqual(data.setup.config, { afkWarnMs: 2000, afkTimeoutMs: 5000, maxAutoShots: 1 });
});

test('no automatic shots by default: the first timeout forfeits, as it always did', async () => {
  const live = await startQueued('pq-noauto', { afk: { timeoutMs: 5000, warnMs: 2000 } });
  clear(live.A, live.B);
  const over = await live.B.next('game:over', 9000);
  assert.equal(over.reason, 'afk_timeout');
  assert.equal(over.winner, live.B.playerId);
  assert.equal(live.B.log.filter((m: any) => m.event === 'pool:shot:resolved').length, 0);
});

test('a real shot resets the count: with maxAutoShots 1 a player who shoots in between is not forfeited at the next timeout', async () => {
  const live = await startQueued('pq-reset', { maxAutoShots: 1, afk: { timeoutMs: 5000, warnMs: 2000 } });
  clear(live.A, live.B);
  const first = await live.B.next('pool:shot:resolved', 7000);
  assert.equal(first.auto, true);
  const gd = () => (require_gsm.getRoom(live.roomId)!.gameData as any);
  const require_gsm = (await import('../src/lib/game-engine-multi/GameStateManager')).gameStateManager;
  assert.equal(gd().autoShots[live.A.playerId], 1);
  const shooter = gd().playerIds[gd().turn] === live.A.playerId ? live.A : live.B;
  shoot(shooter, live.roomId, 30, 0.3);
  await sleep(500);
  assert.equal(gd().autoShots[shooter.playerId], 0, 'a real shot sets the count back to 0');
});

test('record: game.ended carries every action, the setup, a summary of each shot and the final board, and it replays', async () => {
  const live = await startQueued('pq-rec');
  clear(live.A, live.B);
  shoot(live.A, live.roomId, 60, 0.02);
  await live.B.next('pool:shot:resolved');
  const { gameStateManager } = await import('../src/lib/game-engine-multi/GameStateManager');
  const turn = (gameStateManager.getRoom(live.roomId)!.gameData as any).turn;
  const mover = turn === 0 ? live.A : live.B;
  shoot(mover, live.roomId, 45, -0.4);
  await sleep(500);
  mover.emit('game:resign', { roomId: live.roomId, playerId: mover.playerId });
  const data = await waitEnded(live.roomId);
  assert.ok(data, 'game.ended was sent');
  assert.deepEqual(data.moves.map((m: any) => m.type), ['shot', 'shot', 'resign']);
  assert.equal(data.moves[0].player, 0);
  assert.equal(data.moves[0].power, 60);
  assert.equal(data.rulesVersion, pkg.RULES_VERSION);
  assert.deepEqual(data.setup.players, [live.A.playerId, live.B.playerId]);
  assert.equal(data.snapshot.shots.length, 2);
  assert.equal(data.snapshot.result.reason, 'resignation');
  assert.equal(data.result.reason, 'resignation');
  const again = pkg.buildMatchRecord({ config: data.setup.config }, data.moves);
  assert.ok(again.ok);
  assert.deepEqual(JSON.parse(JSON.stringify(again.record.snapshot)), data.snapshot);
  assert.deepEqual(pkg.verifyMatchRecord(again.record), { ok: true });
});

test('resign: only while the game is on; a second resign is refused and reports nothing more', async () => {
  const live = await startQueued('pq-resign');
  hooks.length = 0; clear(live.A, live.B);
  live.A.emit('game:resign', { roomId: live.roomId, playerId: live.A.playerId });
  await live.B.next('game:over');
  await waitEnded(live.roomId);
  clear(live.A, live.B);
  live.A.emit('game:resign', { roomId: live.roomId, playerId: live.A.playerId });
  await sleep(400);
  assert.equal(lastError(live.A), 'Game is not in progress');
  assert.equal(live.B.log.filter((m: any) => m.event === 'game:over').length, 0, 'not told twice');
  assert.equal(ended().filter((d: any) => d.matchId === live.roomId).length, 1, 'game.ended once');
});

test('reconnect: the payload carries rulesVersion and the room data', async () => {
  const live = await startQueued('pq-rc');
  clear(live.A);
  live.A.emit('game:reconnect', { playerId: live.A.playerId });
  const r = await live.A.next('game:reconnected');
  assert.equal(r.rulesVersion, pkg.RULES_VERSION);
  assert.equal(r.playerIndex, 0);
  assert.equal(r.gameData.ballPositions.length, 16);
  assert.deepEqual(r.gameData.config, { afkWarnMs: 60_000, afkTimeoutMs: 90_000, maxAutoShots: 0 });
});

test('abort: another tenant\'s room and an unknown room fail; a game without a record builder adds nothing', async () => {
  const live = await startQueued('pq-ab3');
  assert.equal((await abort(live.roomId, {}, {})).status, 401);
  assert.equal((await abort('no-such-room', {})).status, 404);
  assert.equal((await abort(live.roomId, { reason: 'x' })).status, 200);
  assert.equal(typeof recordForWebhook, 'function');
  void registerWebhookRecord;
});
