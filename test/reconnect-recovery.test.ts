/**
 * Coming back after a dropped connection: the connection check every game answers, what a refused reconnect says (so the app
 * can ask its own server what happened instead of freezing), how an expired token is told apart, and the fresh-token endpoint.
 */
Object.assign(process.env, { NODE_ENV: 'test' });
process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://127.0.0.1:54321';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-key';
process.env.CONFIG_DB_SESSIONS = 'false';            // sessions live in memory
process.env.CONFIG_API_KEY_VERIFICATION = 'false';    // any Bearer key is the built-in dev tenant ("dev-tenant")

import { test, describe, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { FakeSocket, FakeNamespace, sessionFor } from './helpers/fake-socket';

/* eslint-disable @typescript-eslint/no-explicit-any */
let gsm: any;
let auth: any;
let service: any;
let secrets: any;
let base: any;
let chessControl: any;
let tokenRoute: any;

before(async () => {
  ({ gameStateManager: gsm } = await import('../src/lib/game-engine-multi/GameStateManager'));
  auth = await import('../src/lib/socket/session-auth');
  service = await import('../src/lib/gaas/service');
  secrets = await import('../src/lib/gaas/secrets');
  base = await import('../src/lib/games/shared/multi/socket-base');
  chessControl = await import('../src/lib/games/chess/handlers/game-control');
  tokenRoute = await import('../src/app/v1/sessions/[id]/token/route');
});

const made: string[] = [];
afterEach(() => { for (const id of made.splice(0)) gsm.deleteRoom?.(id); });

/** Runs a token through the same handshake a real connection goes through. */
function handshake(token: string, namespaceName = '/ludo') {
  let middleware: ((socket: any, next: (e?: any) => void) => void) | undefined;
  auth.attachSessionAuth({ name: namespaceName, use: (fn: any) => { middleware = fn; } } as any);
  const socket = new FakeSocket('conn-1');
  socket.handshake.auth = { token };
  let error: any;
  middleware!(socket, (e) => { error = e; });
  return { socket, error };
}

// ── the connection check ─────────────────────────────────────────────────────────────────────────

describe('net:ping: every game answers it', () => {
  test('a player socket answers a ping straight away, with no room and no seat', async () => {
    const { socket, error } = handshake(service.mintSessionToken({ sessionId: 's1', tenantId: 't', game: 'ludo', mode: 'live', matchType: 'hosted', roster: [], playerId: 'p1' }));
    assert.equal(error, undefined);
    let answered = 0;
    await socket.fire('net:ping', () => { answered++; });
    assert.equal(answered, 1);
    assert.deepEqual(socket.sent, [], 'and sends nothing else');
  });

  test('a ping with no callback is ignored, not an error', async () => {
    const { socket } = handshake(service.mintSessionToken({ sessionId: 's1', tenantId: 't', game: 'ludo', mode: 'live', matchType: 'hosted', roster: [], playerId: 'p1' }));
    await socket.fire('net:ping');
    await socket.fire('net:ping', 'not a function');
    assert.deepEqual(socket.errors?.() ?? [], []);
  });

  test('a read-only spectator socket may ping too (its connection needs checking as much as anyone\'s)', () => {
    const { socket } = handshake(service.mintSpectatorToken({ sessionId: 's1', tenantId: 't', game: 'ludo', mode: 'live', matchType: 'hosted' }));
    assert.equal(socket.passesGates('net:ping'), true);
    assert.equal(socket.passesGates('ludo:roll', {}), false, 'while everything else stays blocked');
  });
});

// ── an expired token is told apart from a bad one ────────────────────────────────────────────────

describe('a refused handshake says why', () => {
  const claims = { sessionId: 's1', tenantId: 't', game: 'ludo', mode: 'live', matchType: 'hosted', players: [], playerId: 'p1' };

  test('an expired token → TOKEN_EXPIRED (its holder can ask their own server for a fresh one)', () => {
    const old = jwt.sign(claims, secrets.GAAS_JWT_SECRET, { expiresIn: -60 });
    const { error } = handshake(old);
    assert.match(error.message, /invalid or expired/);
    assert.equal(error.data.code, 'TOKEN_EXPIRED');
  });

  test('a token that was never valid → TOKEN_INVALID (retrying with it is pointless)', () => {
    const forged = jwt.sign(claims, 'not-the-real-secret', { expiresIn: 300 });
    assert.equal(handshake(forged).error.data.code, 'TOKEN_INVALID');
    assert.equal(handshake('garbage').error.data.code, 'TOKEN_INVALID');
  });

  test('a good token is accepted', () => {
    const good = jwt.sign(claims, secrets.GAAS_JWT_SECRET, { expiresIn: 300 });
    assert.equal(handshake(good).error, undefined);
  });
});

// ── a refused reconnect says the match is over ───────────────────────────────────────────────────

describe('game:reconnect when the match is already over', () => {
  function finishedRoom(gameType = 'ludo') {
    const p1 = { id: 'p1', socketId: 'old-sock-1', username: 'Ann' };
    const room = gsm.createRoom(gameType, 2, p1);
    gsm.addPlayerToRoom(room.id, { id: 'p2', socketId: 'old-sock-2', username: 'Bob' });
    room.state = 'finished';
    made.push(room.id);
    return room;
  }

  test('the player is told "match_over" (and older clients still get the plain error)', async () => {
    finishedRoom();
    const socket = new FakeSocket('new-sock', sessionFor('p1', 's1'));
    base.registerBaseHandlers(socket, new FakeNamespace(), 'ludo', () => {});
    await socket.fire('game:reconnect', { playerId: 'p1' });
    assert.deepEqual(socket.last('game:reconnect:failed'), { reason: 'match_over' });
    assert.deepEqual(socket.errors(), ['Reconnection failed']);
    assert.equal(socket.last('game:reconnected'), undefined);
  });

  test('a player whose room no longer exists at all is told the same', async () => {
    const socket = new FakeSocket('new-sock', sessionFor('nobody-home', 's1'));
    base.registerBaseHandlers(socket, new FakeNamespace(), 'ludo', () => {});
    await socket.fire('game:reconnect', { playerId: 'nobody-home' });
    assert.deepEqual(socket.last('game:reconnect:failed'), { reason: 'match_over' });
  });

  test('chess says it too', async () => {
    finishedRoom('chess');
    const socket = new FakeSocket('new-sock', sessionFor('p1', 's1'));
    chessControl.registerGameControlHandlers(socket, new FakeNamespace(), () => {});
    await socket.fire('game:reconnect', { playerId: 'p1' });
    assert.deepEqual(socket.last('game:reconnect:failed'), { reason: 'match_over' });
  });

  test('it reveals nothing about the result or why', async () => {
    finishedRoom();
    const socket = new FakeSocket('new-sock', sessionFor('p1', 's1'));
    base.registerBaseHandlers(socket, new FakeNamespace(), 'ludo', () => {});
    await socket.fire('game:reconnect', { playerId: 'p1' });
    assert.deepEqual(Object.keys(socket.last('game:reconnect:failed')), ['reason']);
  });

  test('a live match still reconnects normally', async () => {
    const room = finishedRoom();
    room.state = 'playing';
    const socket = new FakeSocket('new-sock', sessionFor('p1', 's1'));
    base.registerBaseHandlers(socket, new FakeNamespace(), 'ludo', () => {});
    await socket.fire('game:reconnect', { playerId: 'p1' });
    assert.ok(socket.last('game:reconnected'));
    assert.equal(socket.last('game:reconnect:failed'), undefined);
  });
});

// ── the fresh-token endpoint ─────────────────────────────────────────────────────────────────────

describe('POST /v1/sessions/:id/token', () => {
  const call = (id: string, game: string | null, body: unknown, headers: Record<string, string> = { authorization: 'Bearer any-key' }) =>
    tokenRoute.POST(
      new NextRequest(`http://localhost/api/v1/sessions/${id}/token${game ? `?game=${game}` : ''}`, { method: 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) }),
      { params: Promise.resolve({ id }) },
    );

  const newSession = async (tenantId = 'dev-tenant', game = 'ludo') => {
    const { session } = await service.createSession({ id: tenantId, name: tenantId }, game, [{ id: 'p1', displayName: 'Ann' }], 'live', 'hosted');
    return session;
  };

  test('gives the player a fresh token for the same session, the same player and the same game', async () => {
    const session = await newSession();
    const res = await call(session.id, 'ludo', { playerId: 'p1' });
    assert.equal(res.status, 200);
    const body = await res.json();
    const claims = service.verifySessionToken(body.sessionToken);
    assert.deepEqual([claims.sessionId, claims.playerId, claims.game, claims.tenantId], [session.id, 'p1', 'ludo', 'dev-tenant']);
    assert.equal(body.expiresIn, service.SESSION_TTL);
  });

  test('the fresh token really gets through the handshake', async () => {
    const session = await newSession();
    const { sessionToken } = await (await call(session.id, 'ludo', { playerId: 'p1' })).json();
    const { socket, error } = handshake(sessionToken);
    assert.equal(error, undefined);
    assert.equal(socket.data.session.playerId, 'p1');
    assert.equal(socket.data.session.role, 'player');
  });

  test('a numeric player id is accepted (Katika\'s ids are numbers)', async () => {
    const { session } = await service.createSession({ id: 'dev-tenant', name: 'x' }, 'ludo', [{ id: '43', displayName: 'A' }], 'live', 'hosted');
    assert.equal((await call(session.id, 'ludo', { playerId: 43 })).status, 200);
  });

  test('a player who is not part of the session gets nothing — and it looks the same as an unknown session', async () => {
    const session = await newSession();
    const stranger = await call(session.id, 'ludo', { playerId: 'someone-else' });
    const unknown = await call('no-such-session', 'ludo', { playerId: 'p1' });
    assert.equal(stranger.status, 404);
    assert.equal(unknown.status, 404);
    assert.deepEqual(await stranger.json(), await unknown.json());
  });

  test('another tenant\'s session is off limits', async () => {
    const theirs = await newSession('some-other-tenant');
    assert.equal((await call(theirs.id, 'ludo', { playerId: 'p1' })).status, 404);
  });

  test('an ended session cannot get a token', async () => {
    const session = await newSession();
    session.status = 'ended';
    const res = await call(session.id, 'ludo', { playerId: 'p1' });
    assert.equal(res.status, 409);
    assert.equal((await res.json()).sessionToken, undefined);
  });

  test('a player whose match is already over cannot get a token to connect to nothing', async () => {
    const session = await newSession();
    const room = gsm.createRoom('ludo', 2, { id: 'p1', socketId: 'x', username: 'Ann' });
    room.state = 'finished';
    made.push(room.id);
    assert.equal((await call(session.id, 'ludo', { playerId: 'p1' })).status, 409);
  });

  test('bad requests are refused before anything is minted', async () => {
    const session = await newSession();
    assert.equal((await call(session.id, null, { playerId: 'p1' })).status, 400, 'no game');
    assert.equal((await call(session.id, 'constructor', { playerId: 'p1' })).status, 400, 'a name from the object prototype is not a game');
    assert.equal((await call(session.id, 'ludo', {})).status, 400, 'no player');
    assert.equal((await call(session.id, 'ludo', { playerId: '' })).status, 400);
    assert.equal((await call(session.id, 'ludo', undefined)).status, 400, 'no body');
  });

  test('without an API key nothing is minted', async () => {
    const session = await newSession();
    const res = await call(session.id, 'ludo', { playerId: 'p1' }, {});
    assert.equal(res.status, 401);
    assert.equal((await res.json()).sessionToken, undefined);
  });
});
