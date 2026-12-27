/**
 * The `game.ended` webhook of a checkers match carries the match's moves (`moves`, oldest first, each `{ move, playerId, timestamp }`). Real sockets, the real
 * handlers and the real webhook code; only `fetch` is replaced, to catch what would be POSTed to the tenant.
 * Other games do not send `moves` yet (see GAMES_WITH_MOVES_IN_WEBHOOK in games/shared/session.ts).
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
let recordForWebhook: (game: string, room: any) => Record<string, unknown> | undefined;
let registerWebhookRecord: (game: string, build: (room: any) => Record<string, unknown>) => void;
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
  pkg = await import('@beta-gamer/checkers');
  ({ recordForWebhook, registerWebhookRecord } = await import('../src/lib/games/shared/session'));
  httpServer = http.createServer();
  io = new Server(httpServer, { path: '/socket/io', serverClient: false } as any);
  (await import('../src/lib/games/checkers/socket-handlers')).initializeCheckersHandlers(io);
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

async function seat(id: string) {
  const { session, tokens } = await service.createSession(owner.getOwnerTenant(), 'checkers', [{ id, displayName: id }], 'live', 'private');
  const socket = connect(`http://127.0.0.1:${port}/checkers`, { path: '/socket/io', auth: { token: tokens[id] }, transports: ['websocket'], reconnection: false });
  const client = new Client(socket, id);
  await new Promise<void>((res, rej) => { socket.on('connect', () => res()); socket.on('connect_error', rej); });
  return { client, sessionId: session.id as string };
}

/** The room-code way in (hosted:create, then private:join). The host is the first seat, red, who moves first. */
async function startPrivate(tag: string) {
  const host = await seat(`${tag}-host`);
  const guest = await seat(`${tag}-guest`);
  host.client.emit('hosted:create', { username: 'Host', playerId: host.client.playerId, sessionId: host.sessionId });
  const created = await host.client.next('private:created');
  guest.client.emit('private:join', { username: 'Guest', playerId: guest.client.playerId, roomCode: created.roomCode, sessionId: guest.sessionId });
  const [sh, sg] = await Promise.all([host.client.next('game:started'), guest.client.next('game:started')]);
  const [first, second] = sh.color === 'red' ? [host.client, guest.client] : [guest.client, host.client];
  return { first, second, roomId: sh.roomId as string };
}

/** The queue way in (matchmaking:join; the matchmaker pairs them after its short countdown). */
async function startQueued(tag: string) {
  const a = await seat(`${tag}-a`);
  const b = await seat(`${tag}-b`);
  for (const p of [a, b]) p.client.emit('matchmaking:join', { username: p.client.playerId, playerId: p.client.playerId, sessionId: p.sessionId });
  const [sa] = await Promise.all([a.client.next('game:started', 10000), b.client.next('game:started', 10000)]);
  const [first, second] = sa.color === 'red' ? [a.client, b.client] : [b.client, a.client];
  return { first, second, roomId: sa.roomId as string };
}

/** The first `count` plies of a legal game (always the first legal move), in the wire shape the apps send. */
function legalPlies(count: number): Array<Record<string, unknown>> {
  let state = pkg.initialState();
  const out: Array<Record<string, unknown>> = [];
  for (let i = 0; i < count; i++) {
    const move = pkg.legalMoves(state)[0];
    out.push(pkg.toLegacyMove({ from: move.from, path: move.path, captures: move.captures ?? [] }));
    const r = pkg.applyMove(state, move);
    assert.ok(r.ok);
    state = r.state;
  }
  return out;
}

async function play(roomId: string, players: Client[], plies: Array<Record<string, unknown>>) {
  for (let i = 0; i < plies.length; i++) {
    const who = players[i % 2];
    who.emit('game:move', { roomId, move: plies[i], playerId: who.playerId });
    await new Promise((r) => setTimeout(r, 70));
  }
}

async function endedHook(matchId: string) {
  const t = Date.now();
  for (;;) {
    const hit = hooks.find((h) => h.event === 'game.ended' && h.body.data.matchId === matchId);
    if (hit) return hit.body.data;
    if (Date.now() - t > 5000) throw new Error('no game.ended webhook was sent');
    await new Promise((r) => setTimeout(r, 25));
  }
}

test('a queued match that ends by resignation: game.ended carries every move, oldest first, with who played it', async () => {
  const { first, second, roomId } = await startQueued('queued');
  const plies = legalPlies(4);
  await play(roomId, [first, second], plies);
  second.emit('game:resign', { roomId, playerId: second.playerId });
  const data = await endedHook(roomId);
  assert.equal(data.result.reason, 'resignation');
  assert.deepEqual(data.moves.map((m: any) => m.move), plies);
  assert.deepEqual(data.moves.map((m: any) => m.playerId), [first, second, first, second].map((c) => c.playerId));
  assert.ok(data.moves.every((m: any) => typeof m.timestamp === 'number'));
  // the final state and the rules version come with the moves: replaying the moves with the shared rules gives the snapshot
  assert.equal(data.rulesVersion, pkg.RULES_VERSION);
  let state = pkg.initialState();
  for (const ply of plies) {
    const found = pkg.findLegacyMove(state, ply);
    assert.ok(found.ok);
    state = pkg.applyMove(state, found.move).state;
  }
  assert.deepEqual(data.snapshot, state);
});

test('a room-code match sends the moves played so far when it ends', async () => {
  const { first, second, roomId } = await startPrivate('private');
  const plies = legalPlies(1);
  await play(roomId, [first, second], plies);
  first.emit('game:resign', { roomId, playerId: first.playerId });
  const data = await endedHook(roomId);
  assert.deepEqual(data.moves.map((m: any) => m.move), plies);
  assert.equal(data.moves[0].playerId, first.playerId);
});

test('a match with no moves sends an empty list, not a missing field', async () => {
  const { first, roomId } = await startPrivate('none');
  first.emit('game:resign', { roomId, playerId: first.playerId });
  const data = await endedHook(roomId);
  assert.deepEqual(data.moves, []);
  assert.deepEqual(data.snapshot, pkg.initialState());
  assert.equal(data.rulesVersion, pkg.RULES_VERSION);
});

test('only the game that registered adds a record', () => {
  assert.equal(recordForWebhook('connect4', { moveHistory: [{ column: 1 }], gameData: {} }), undefined);
});

test('stored moves that are not a legal game: the moves go out as stored and the snapshot is the room\'s own board', () => {
  const board = new Array(64).fill(null);
  const out: any = recordForWebhook('checkers', { moveHistory: [{ move: { from: 1, to: 2 } }], gameData: { board, currentPlayer: 'black', halfmoveClock: 3 } });
  assert.deepEqual(out.moves, [{ move: { from: 1, to: 2 } }]);
  assert.deepEqual(out.snapshot, { board, turn: 'black', halfmoveClock: 3 });
  assert.equal(out.rulesVersion, pkg.RULES_VERSION);
});
