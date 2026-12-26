/**
 * End to end over REAL sockets: a real socket.io server with the real ludo / chkobe / archery handlers, real clients, real
 * tokens. Proves what a spectator is sent when they join (the game's own state, never a hand or a socket id), that a spectator
 * token cannot act, and that one player cannot move for another. Only the database and Redis are absent.
 */
Object.assign(process.env, { NODE_ENV: 'test' });   // (Object.assign: Next's typings make NODE_ENV read-only)
process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://127.0.0.1:54321';
process.env.CONFIG_DB_SESSIONS = 'false';   // no database: a session look-up answers "not found" at once instead of trying to connect
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-key';

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Server } from 'socket.io';
import { io as connect, type Socket as ClientSocket } from 'socket.io-client';

/* eslint-disable @typescript-eslint/no-explicit-any */
let httpServer: http.Server;
let io: Server;
let port = 0;
let service: any;
let configs: any;
let gsm: any;

before(async () => {
  service = await import('../src/lib/gaas/service');
  configs = await import('../src/lib/games/shared/game-configs');
  ({ gameStateManager: gsm } = await import('../src/lib/game-engine-multi/GameStateManager'));
  httpServer = http.createServer();
  io = new Server(httpServer, { path: '/socket/io', serverClient: false } as any);
  (await import('../src/lib/games/chkobe/socket-handlers')).initializeChkobeHandlers(io);
  (await import('../src/lib/games/ludo/socket-handlers')).initializeLudoHandlers(io);
  (await import('../src/lib/games/archery/socket-handlers')).initializeArcheryHandlers(io);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  port = (httpServer.address() as AddressInfo).port;
});

const open: ClientSocket[] = [];
after(async () => {
  for (const s of open) s.disconnect();
  await new Promise<void>((resolve) => io.close(() => resolve()));
});

/** A client that remembers every event it receives, so a test can look back at what it was sent. */
class Client {
  log: Array<{ event: string; payload: any }> = [];
  constructor(public socket: ClientSocket, public playerId: string) {
    socket.onAny((event: string, payload: any) => this.log.push({ event, payload }));
    open.push(socket);
  }
  emit(event: string, payload?: unknown) { this.socket.emit(event, payload); }
  all(event: string) { return this.log.filter((m) => m.event === event).map((m) => m.payload); }
  errors() { return this.all('error').map((e) => e?.message as string); }
  async next(event: string, ms = 6000): Promise<any> {
    const started = Date.now();
    for (;;) {
      const hit = this.log.find((m) => m.event === event);
      if (hit) return hit.payload;
      if (Date.now() - started > ms) throw new Error(`timed out waiting for "${event}" (got: ${this.log.map((m) => m.event === 'error' ? `error: ${m.payload?.message}` : m.event).join(', ') || 'nothing'})`);
      await new Promise((r) => setTimeout(r, 15));
    }
  }
}

async function client(game: string, token: string, playerId: string): Promise<Client> {
  const socket = connect(`http://127.0.0.1:${port}/${game}`, { path: '/socket/io', auth: { token }, transports: ['websocket'], reconnection: false });
  const c = new Client(socket, playerId);
  await new Promise<void>((resolve, reject) => {
    socket.on('connect', () => resolve());
    socket.on('connect_error', (e) => reject(new Error(`could not connect to /${game}: ${e.message}`)));
  });
  return c;
}

const TENANT = { id: 'tenant-a', name: 'Tenant A' } as any;

/**
 * Starts a real private match with every seat filled. Each player gets their own session and token, made the way the API makes
 * them (in memory here, since there is no session database). Returns the players in seat order, the room id and the session
 * the room was created under (what the tenant's POST /v1/rooms/:roomId/spectate reads).
 */
async function startMatch(game: string, tag: string) {
  const cfg = configs.getMatchConfig(game);
  const seats = cfg.groupMaxSize * cfg.maxGroups;
  const players: Client[] = [];
  const sessions: string[] = [];
  for (let i = 0; i < seats; i++) {
    const id = `${tag}-p${i}`;
    const { session, tokens } = await service.createSession(TENANT, game, [{ id, displayName: `P${i}` }], 'live', 'private');
    sessions.push(session.id);
    players.push(await client(game, tokens[id], id));
  }
  players[0].emit('private:create', { username: 'Host', playerId: players[0].playerId, sessionId: sessions[0] });
  const created = await players[0].next('private:created');
  for (let i = 1; i < seats; i++) {
    players[i].emit('private:join', { username: `Guest${i}`, playerId: players[i].playerId, roomCode: created.roomCode, sessionId: sessions[i] });
    await players[i].next('private:player_joined'); // one at a time, so which player starts the match is not a race
  }
  const started = await Promise.all(players.map((p) => p.next('game:started')));
  const roomId = started[0].roomId as string;
  const roomSessionId = gsm.getRoom(roomId)?.gameData?.sessionId as string;
  assert.ok(roomSessionId, 'the room has a session');
  return { players, roomId, sessionId: roomSessionId, started };
}

async function spectate(game: string, roomId: string, sessionId: string) {
  const token = service.mintSpectatorToken({ sessionId, tenantId: 'tenant-a', game, mode: 'live', matchType: 'private' });
  const viewer = await client(game, token, 'viewer');
  viewer.emit('game:spectate', { roomId, username: 'Sam' });
  const joined = await viewer.next('game:spectate:joined');
  return { viewer, joined };
}

// A game's own `scene` (archery's shoot-out level is called `difficulty`) is game state, not a seat detail, so it is skipped.
const noSeatDetails = (payload: unknown) => {
  const json = JSON.stringify(payload, (key, value) => (key === 'scene' ? undefined : value));
  return ['socketId', 'isBot', 'difficulty', 'botId'].filter((k) => json.includes(`"${k}"`));
};

describe('chkobe: a viewer sees the table, never a hand', () => {
  test('the join state is the public table state, every hand is hidden, and no seat details are sent', async () => {
    const { players, roomId, sessionId, started } = await startMatch('chkobe', 'chk');
    assert.ok(started.every((s: any) => Array.isArray(s.hand) && s.hand.length > 0), 'the players themselves do get their cards');

    const { joined } = await spectate('chkobe', roomId, sessionId);
    assert.equal(joined.roomId, roomId);
    assert.ok(joined.publicState, 'there is a public table state to draw');
    assert.ok(joined.rules, 'and the rules');
    assert.ok(joined.publicState.players.every((p: any) => p.hand === undefined && typeof p.handCount === 'number'), 'every hand is hidden — only the number of cards shows');
    assert.equal(JSON.stringify(joined).includes('"hand":['), false, 'no hand anywhere in what a viewer receives');
    assert.deepEqual(noSeatDetails(joined), []);
    assert.equal(joined.spectatorCount, 1);
    assert.equal(joined.players.length, players.length);
  });

  test('the players are told someone is watching — a count, not who', async () => {
    const { players, roomId, sessionId } = await startMatch('chkobe', 'chk2');
    await spectate('chkobe', roomId, sessionId);
    const counts = await players[1].next('spectators:count');
    assert.deepEqual(counts, { roomId, count: 1 });
  });

  test('a viewer cannot act: the game event is dropped and answered with an error', async () => {
    const { players, roomId, sessionId } = await startMatch('chkobe', 'chk3');
    const { viewer } = await spectate('chkobe', roomId, sessionId);
    viewer.emit('chkobe:draw', { roomId, playerId: players[0].playerId });
    await viewer.next('error');
    assert.match(viewer.errors().at(-1)!, /Spectators cannot send this event/);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(players.some((p) => p.all('chkobe:drew').length > 0), false, 'nothing reached the game');
  });

  test('one player cannot move for another: naming their seat is refused', async () => {
    const { players, roomId } = await startMatch('chkobe', 'chk4');
    players[1].emit('chkobe:draw', { roomId, playerId: players[0].playerId });
    await players[1].next('error');
    assert.equal(players[1].errors().at(-1), 'Not your seat');
  });
});

describe('ludo: a viewer is sent the board state and rules', () => {
  test('join state has the game state and rules, and no seat details', async () => {
    const { roomId, sessionId } = await startMatch('ludo', 'lud');
    const { joined } = await spectate('ludo', roomId, sessionId);
    assert.ok(joined.state, 'the board state');
    assert.ok(joined.rules, 'and the rules');
    assert.deepEqual(noSeatDetails(joined), []);
    assert.equal(joined.spectatorCount, 1);
  });

  test('a viewer cannot roll the dice, and one player cannot roll for another', async () => {
    const { players, roomId, sessionId } = await startMatch('ludo', 'lud2');
    const { viewer } = await spectate('ludo', roomId, sessionId);
    viewer.emit('ludo:roll', { roomId, playerId: players[0].playerId });
    await viewer.next('error');
    assert.match(viewer.errors().at(-1)!, /Spectators cannot send this event/);

    players[1].emit('ludo:roll', { roomId, playerId: players[0].playerId });
    await players[1].next('error');
    assert.equal(players[1].errors().at(-1), 'Not your seat');
  });
});

describe('archery: a viewer is sent state, rules and running totals', () => {
  test('join state has all three, and no seat details', async () => {
    const { roomId, sessionId } = await startMatch('archery', 'arc');
    const { joined } = await spectate('archery', roomId, sessionId);
    assert.ok(joined.state, 'the range state');
    assert.ok(joined.rules, 'the rules');
    assert.ok(joined.totals, 'the running totals');
    assert.deepEqual(noSeatDetails(joined), []);
  });
});

describe('no token, no way in', () => {
  test('a socket with a token for the wrong session is refused when it tries to watch', async () => {
    const { roomId } = await startMatch('ludo', 'lud3');
    const { viewer } = await (async () => {
      const token = service.mintSpectatorToken({ sessionId: 'someone-elses-session', tenantId: 'tenant-b', game: 'ludo', mode: 'live', matchType: 'private' });
      const v = await client('ludo', token, 'intruder');
      v.emit('game:spectate', { roomId, username: 'Eve' });
      await v.next('error');
      return { viewer: v };
    })();
    assert.equal(viewer.errors().at(-1), 'Not authorized to spectate this session');
    assert.equal(viewer.all('game:spectate:joined').length, 0);
  });
});
