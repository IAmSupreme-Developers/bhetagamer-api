/**
 * Two things a tenant needs to deal with a match it did not start itself:
 *  1. `match.started` says HOW the match was started (`origin`), who sent it (`initiatedBy`, socket starts only) and the
 *     group/ticket ids it was built from, so the tenant can tell its own matches from foreign ones.
 *  2. POST /v1/rooms/:roomId/abort stops a running match: players are told, `game.ended` says `cancelled` with the
 *     tenant's reason, the players are freed, and only the owning tenant can do it.
 * Real sockets, the real ludo handlers, the real routes and webhook code; only `fetch` is replaced.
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
  pkg = await import('@beta-gamer/ludo');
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
  const { session, tokens } = await service.createSession(owner.getOwnerTenant(), 'ludo', [{ id, displayName: id }], 'live', matchType);
  const socket = connect(`http://127.0.0.1:${port}/ludo`, { path: '/socket/io', auth: { token: tokens[id] }, transports: ['websocket'], reconnection: false });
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
  const [first, second] = sa.color === 'red' ? [a.client, b.client] : [b.client, a.client];
  return { X: first, O: second, roomId: sa.roomId as string };
}


const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function bus() {
  const { default: eventbus } = await import('../src/lib/socket/eventbus');
  const { resolveMatchConfig } = await import('../src/lib/games/shared/game-configs');
  const tenantId = owner.getOwnerTenant().id as string;
  const config = resolveMatchConfig('ludo' as any, undefined);
  const call = <T>(event: string, extra: Record<string, unknown>) =>
    new Promise<T>((resolve) => (eventbus as any).dispatch(event, { game: 'ludo', tenantId, config, ...extra, callback: resolve }));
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
  const config = resolveMatchConfig('ludo' as any, undefined);
  return <T>(event: string, extra: Record<string, unknown>) =>
    new Promise<T>((resolve) => (eventbus as any).dispatch(event, { game: 'ludo', tenantId, config, ...extra, callback: resolve }));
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
  assert.deepEqual(await res.json(), { status: 'aborted', roomId: live.roomId, game: 'ludo', reason: 'unrecognized_start' });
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
  live.X.emit('ludo:roll', { roomId: live.roomId, playerId: live.X.playerId,  });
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
  const foreign = gameStateManager.createRoom('ludo', 2, { id: 'f1', socketId: 'sf1', username: 'F1' } as any);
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

// ── ludo-specific: the match record, and nothing is reported twice after an abort ─────────────────────────────
type Act = { type: 'roll'; playerId: string; dice: number } | { type: 'move'; playerId: string; tokenId: string };

/** Plays `steps` real actions over the sockets (roll, then move the first movable token, ...) and returns what was played. */
async function playSteps(live: any, steps: number): Promise<{ played: Act[]; state: any }> {
  const byId = new Map<string, any>([[live.X.playerId, live.X], [live.O.playerId, live.O]]);
  const first = live.X.log.find((m: any) => m.event === 'game:started').payload;
  let state: any = first.state;
  const played: Act[] = [];
  const nextEvent = async (c: any, event: string, seen: number) => {
    const t = Date.now();
    for (;;) {
      const hits = c.log.filter((m: any) => m.event === event);
      if (hits.length > seen) return hits[seen].payload;
      if (Date.now() - t > 5000) throw new Error(`timed out waiting for ${event}`);
      await sleep(20);
    }
  };
  for (let i = 0; i < steps && !state.gameOver; i++) {
    const current = state.players[state.currentTurn].id as string;
    const c = byId.get(current)!;
    if (!state.rolled) {
      const seen = c.log.filter((m: any) => m.event === 'ludo:rolled').length;
      c.emit('ludo:roll', { roomId: live.roomId, playerId: current });
      const p = await nextEvent(c, 'ludo:rolled', seen);
      played.push({ type: 'roll', playerId: current, dice: p.dice });
      state = p.state;
    } else {
      const tokenId = state.movableTokens[0] as string;
      const seen = c.log.filter((m: any) => m.event === 'ludo:moved').length;
      c.emit('ludo:move', { roomId: live.roomId, playerId: current, tokenId });
      const p = await nextEvent(c, 'ludo:moved', seen);
      played.push({ type: 'move', playerId: current, tokenId });
      state = p.state;
    }
  }
  return { played, state };
}

/** A fixed sequence of "random" numbers (the dice are Math.random on the server, which runs in this process). Returns the function that puts the real one back. */
function seedMath(seed: number): () => void {
  const real = Math.random;
  let s = seed >>> 0;
  Math.random = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  return () => { Math.random = real; };
}

test('record: game.ended carries every roll and move in order, the setup, and a final state equal to the server\'s own', async () => {
  // Fixed dice. With real ones, a 6 (needed to leave the base) sometimes does not come up in 16 rolls, and then no move is ever played: the test
  // failed about 1 run in 3 for that reason alone, whatever the code did.
  const unseed = seedMath(11);
  let live: any; let played: Act[]; let state: any;
  try {
    live = await startQueued('rec');
    ({ played, state } = await playSteps(live, 16));
  } finally {
    unseed();
  }
  assert.ok(played.length >= 8 && played.some((a) => a.type === 'move'), 'a real sequence with moves was played');
  live.X.emit('game:resign', { roomId: live.roomId, playerId: live.X.playerId });
  const t = Date.now();
  let data: any;
  for (;;) {
    data = hooks.find((h) => h.event === 'game.ended' && h.body.data.matchId === live.roomId)?.body.data;
    if (data || Date.now() - t > 6000) break;
    await sleep(25);
  }
  assert.ok(data, 'game.ended was sent');
  assert.deepEqual(data.moves, played);
  assert.deepEqual(data.setup.players, [live.X.playerId, live.O.playerId]);
  assert.deepEqual(data.setup.colors, ['red', 'blue']);
  assert.equal(data.rulesVersion, pkg.RULES_VERSION);
  const parsed = pkg.fromWire(state);
  assert.ok(parsed.ok);
  assert.deepEqual(data.snapshot, parsed.state, 'the snapshot is the state the server held');
  // the record rebuilds from the webhook data alone
  const again = pkg.buildMatchRecord(data.setup, data.moves);
  assert.ok(again.ok);
  assert.deepEqual(again.record.snapshot, data.snapshot);
});

test('record: a match with no actions sends an empty list and the opening state', async () => {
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
  assert.deepEqual(data.snapshot, pkg.initialState([live.X.playerId, live.O.playerId]));
});

test('abort in the middle of an animation: one game.over, one game.ended, and nothing re-arms afterwards', async () => {
  const live = await startQueued('idem');
  // a roll starts timers (animation hand-off, the next player\'s clock); abort straight after it
  const current = live.X.log.find((m: any) => m.event === 'game:started').payload.state.players[0].id;
  const roller: any = current === live.X.playerId ? live.X : live.O;
  roller.emit('ludo:roll', { roomId: live.roomId, playerId: roller.playerId });
  await sleep(150);
  hooks.length = 0;
  (live.X as any).log.length = 0; (live.O as any).log.length = 0;
  assert.equal((await abort(live.roomId, { reason: 'mid_animation' })).status, 200);
  await sleep(3500); // longer than the roll animation and the number display
  for (const c of [live.X, live.O] as any[]) {
    const events = c.log.map((m: any) => m.event);
    assert.equal(events.filter((e: string) => e === 'game:over').length, 1, `${c.playerId}: told once`);
    const over = events.indexOf('game:over');
    const after = events.slice(over + 1);
    assert.equal(after.includes('ludo:turn_clock'), false, 'no clock was started after the abort');
    assert.equal(after.includes('ludo:afk_warning'), false, 'no AFK warning after the abort');
  }
  assert.equal(hooks.filter((h) => h.event === 'game.ended' && h.body.data.matchId === live.roomId).length, 1, 'reported to the tenant once');
  // a late resign cannot report the match a second time
  live.O.emit('game:resign', { roomId: live.roomId, playerId: live.O.playerId });
  await sleep(500);
  assert.equal(hooks.filter((h) => h.event === 'game.ended' && h.body.data.matchId === live.roomId).length, 1, 'still once after a late resign');
});

test('abort right after the WINNING move: the delayed "game over" of the win does not announce or report the match a second time', async () => {
  const live = await startQueued('win');
  const { gameStateManager } = await import('../src/lib/game-engine-multi/GameStateManager');
  const startState = live.X.log.find((m: any) => m.event === 'game:started').payload.state;
  const firstId = startState.players[0].id as string;
  const mover: any = firstId === live.X.playerId ? live.X : live.O;
  // Put the room one move from a win: red's other three tokens are home and the last one is five steps from home, with a 5 rolled.
  const s = pkg.initialState([live.X.playerId, live.O.playerId].sort((a, b) => (a === firstId ? -1 : b === firstId ? 1 : 0)));
  const red = s.players[0]!;
  red.tokens.forEach((t: any, i: number) => { if (i < 3) { t.position = 57; t.finished = true; } else { t.position = 52; } });
  s.dice = 5; s.rolled = true;
  const room: any = gameStateManager.getRoom(live.roomId);
  room.gameData.gameState = pkg.toWire(s);
  gameStateManager.setGameData(live.roomId, room.gameData);
  hooks.length = 0;
  (live.X as any).log.length = 0; (live.O as any).log.length = 0;

  mover.emit('ludo:move', { roomId: live.roomId, playerId: mover.playerId, tokenId: 'red_3' });
  await sleep(100); // the winning move is made; its game over is scheduled for after the pawn animation
  assert.equal((live.X as any).log.some((m: any) => m.event === 'game:over'), false, 'the win has not been announced yet');
  assert.equal((await abort(live.roomId, { reason: 'at_the_finish' })).status, 200);
  await sleep(2500); // well past the pawn animation
  for (const c of [live.X, live.O] as any[]) {
    const overs = c.log.filter((m: any) => m.event === 'game:over');
    assert.equal(overs.length, 1, `${c.playerId}: announced once`);
    assert.equal(overs[0].payload.reason, 'cancelled', 'and it is the abort, not the win');
  }
  const ended = hooks.filter((h) => h.event === 'game.ended' && h.body.data.matchId === live.roomId);
  assert.equal(ended.length, 1, 'reported to the tenant once');
  assert.equal(ended[0].body.data.result.reason, 'cancelled');
});
