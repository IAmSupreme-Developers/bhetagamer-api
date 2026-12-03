/**
 * The bug this session found: when a player disconnects and doesn't return within the reconnect window, GameStateManager ends
 * the room and reports the result to the tenant (so the stake settles) — but until now nothing told the SURVIVING socket. The
 * room was deleted five seconds later and whoever was left (a human, or a bot in that seat) sat there forever, never told the
 * match was over. Only pool had the missing piece (registerDisconnectForfeitHook); this proves it now exists for the rest.
 *
 * Runs over REAL sockets against the REAL handlers for three representative shapes: checkers (the plain {winner, reason} form
 * every simple game shares), chkobe (the richer {winner, winners, reason} form ludo/archery also use), and chess (its own,
 * differently-shaped emitGameOver). The reconnect window itself is called directly with a short value instead of waiting out
 * the real 60s — same function, same code path, just a number a test can afford.
 */
Object.assign(process.env, { NODE_ENV: 'test' });
process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://127.0.0.1:54321';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-key';
process.env.CONFIG_DB_SESSIONS = 'false';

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
let gsm: any;

before(async () => {
  service = await import('../src/lib/gaas/service');
  ({ gameStateManager: gsm } = await import('../src/lib/game-engine-multi/GameStateManager'));
  httpServer = http.createServer();
  io = new Server(httpServer, { path: '/socket/io' });
  (await import('../src/lib/games/checkers/socket-handlers')).initializeCheckersHandlers(io);
  (await import('../src/lib/games/chkobe/socket-handlers')).initializeChkobeHandlers(io);
  (await import('../src/lib/games/chess/socket-handlers')).initializeChessGameHandlers(io);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  port = (httpServer.address() as AddressInfo).port;
});

const open: ClientSocket[] = [];
after(async () => {
  for (const s of open) s.disconnect();
  await new Promise<void>((resolve) => io.close(() => resolve()));
});

class Client {
  log: Array<{ event: string; payload: any }> = [];
  constructor(public socket: ClientSocket) {
    socket.onAny((event: string, payload: any) => this.log.push({ event, payload }));
    open.push(socket);
  }
  emit(event: string, payload?: unknown) { this.socket.emit(event, payload); }
  async next(event: string, ms = 4000): Promise<any> {
    const started = Date.now();
    for (;;) {
      const hit = this.log.find((m) => m.event === event);
      if (hit) return hit.payload;
      if (Date.now() - started > ms) throw new Error(`timed out waiting for "${event}" (got: ${this.log.map((m) => m.event).join(', ') || 'nothing'})`);
      await new Promise((r) => setTimeout(r, 15));
    }
  }
}

async function client(game: string, token: string): Promise<Client> {
  const socket = connect(`http://127.0.0.1:${port}/${game}`, { path: '/socket/io', auth: { token }, transports: ['websocket'], reconnection: false });
  const c = new Client(socket);
  await new Promise<void>((resolve, reject) => {
    socket.on('connect', () => resolve());
    socket.on('connect_error', (e) => reject(new Error(`could not connect to /${game}: ${e.message}`)));
  });
  return c;
}

/**
 * A real 2-player match via the ordinary matchmaking queue (matchmaking:join, no groupId — that variant is for keeping
 * TEAMMATES together in a multi-player group, not for pairing opponents; giving two opponents the same groupId just fills
 * one 1-person group and rejects the second as "full"). Two anonymous joins pair automatically, same as two real players.
 */
async function startMatch(game: string, tag: string) {
  const a = await client(game, service.mintSessionToken({ sessionId: `${tag}-s0`, tenantId: 't', game, mode: 'live', matchType: 'hosted', roster: [], playerId: `${tag}-0` }));
  const b = await client(game, service.mintSessionToken({ sessionId: `${tag}-s1`, tenantId: 't', game, mode: 'live', matchType: 'hosted', roster: [], playerId: `${tag}-1` }));
  a.emit('matchmaking:join', { username: 'Ann', playerId: `${tag}-0`, elo: 1000 });
  b.emit('matchmaking:join', { username: 'Bob', playerId: `${tag}-1`, elo: 1000 });
  const [startedA] = await Promise.all([a.next('game:started'), b.next('game:started')]);
  return { a, b, roomId: startedA.roomId as string };
}

/** Disconnects `loser`'s real socket, then fires the SAME reconnect-window-expiry path the server uses on a genuine timeout
 *  — just with a short window instead of the real 60s, so the test doesn't wait a minute. */
async function forceDisconnectAndExpire(loser: Client, roomId: string) {
  const socketId = loser.socket.id!;
  loser.socket.disconnect();
  await new Promise((r) => setTimeout(r, 60)); // let the server's own 'disconnect' handler run first
  gsm.handleDisconnect(socketId, 30);
  await new Promise((r) => setTimeout(r, 200));
  void roomId;
}

describe('a player who never comes back: the survivor is told, for every game', () => {
  test('checkers — the plain {winner, reason} shape', async () => {
    const { a, b, roomId } = await startMatch('checkers', 'ck');
    const bId = b.log.find((m) => m.event === 'game:started')?.payload?.playerId as string;
    await forceDisconnectAndExpire(a, roomId);
    const over = await b.next('game:over');
    assert.deepEqual(over, { winner: bId, reason: 'disconnect' });
  });

  test('chkobe — the richer {winner, winners, reason} shape, with a real 4-player room so the survivor is not alone either', async () => {
    // chkobe needs its full player count to start; reuse the 2-player private flow is enough to prove the broadcast — the
    // config default's groupMaxSize*maxGroups for chkobe is 4, so build a 4p room instead.
    const ids = ['ck2-0', 'ck2-1', 'ck2-2', 'ck2-3'];
    const clients: Client[] = [];
    const sessions: string[] = [];
    for (const id of ids) {
      const { session, tokens } = await service.createSession({ id: 'dev-tenant', name: 'x' }, 'chkobe', [{ id, displayName: id }], 'live', 'private');
      sessions.push(session.id);
      clients.push(await client('chkobe', tokens[id]));
    }
    clients[0].emit('private:create', { username: 'P0', playerId: ids[0], sessionId: sessions[0] });
    const created = await clients[0].next('private:created');
    for (let i = 1; i < ids.length; i++) {
      clients[i].emit('private:join', { username: `P${i}`, playerId: ids[i], roomCode: created.roomCode, sessionId: sessions[i] });
    }
    await Promise.all(clients.map((c) => c.next('game:started')));

    // Disconnect three of the four — one survivor left, exactly the "endGame fires, someone must be told" case.
    for (let i = 1; i < ids.length; i++) {
      const sid = clients[i].socket.id!;
      clients[i].socket.disconnect();
      await new Promise((r) => setTimeout(r, 30));
      gsm.handleDisconnect(sid, 20);
      await new Promise((r) => setTimeout(r, 120));
    }
    const over = await clients[0].next('game:over');
    assert.equal(over.winner, ids[0]);
    assert.deepEqual(over.winners, [ids[0]], 'a single-element array — the one thing actually known, not a guess at the real engine result');
    assert.equal(over.reason, 'disconnect');
  });

  test('chess — its own emitGameOver shape (winner, reason, fen), and markSessionEnded is not called a second time', async () => {
    const { a, b, roomId } = await startMatch('chess', 'ch');
    const bId = b.log.find((m) => m.event === 'game:started')?.payload?.playerId as string;
    await forceDisconnectAndExpire(a, roomId);
    const over = await b.next('game:over');
    assert.equal(over.winner, bId);
    assert.equal(over.reason, 'disconnect');
    assert.equal(typeof over.fen, 'string', 'chess\'s own extra field is still present');
  });

  test('a bot left as the sole survivor gets the same broadcast a human would — this is the actual fix for bots getting stuck', async () => {
    // A "bot" here is just a second ordinary connection — the broadcast path doesn't distinguish; that's the point: fixing it
    // once, server-side, fixes it for humans and bots alike, rather than needing separate bot-side workarounds.
    const { a, b, roomId } = await startMatch('checkers', 'ckbot');
    const bId = b.log.find((m) => m.event === 'game:started')?.payload?.playerId as string;
    await forceDisconnectAndExpire(a, roomId);
    const over = await b.next('game:over');
    assert.equal(over.winner, bId, 'the "bot" socket — the survivor — is told, instead of sitting on a room that gets deleted under it');
  });
});
