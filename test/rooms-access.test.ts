/**
 * GET /v1/rooms and POST /v1/rooms/:roomId/spectate: a tenant only ever sees, and can only watch, ITS OWN matches — and a call
 * with no API key gets nothing.
 */
Object.assign(process.env, { NODE_ENV: 'test' });   // (Object.assign: Next's typings make NODE_ENV read-only)
process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://127.0.0.1:54321';
process.env.CONFIG_DB_SESSIONS = 'false';   // sessions live in memory here
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-key';

import { test, describe, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

/* eslint-disable @typescript-eslint/no-explicit-any */
let gsm: any;
let access: any;
let service: any;
let roomsRoute: any;
let spectateRoute: any;

before(async () => {
  ({ gameStateManager: gsm } = await import('../src/lib/game-engine-multi/GameStateManager'));
  access = await import('../src/lib/gaas/room-access');
  service = await import('../src/lib/gaas/service');
  roomsRoute = await import('../src/app/v1/rooms/route');
  spectateRoute = await import('../src/app/v1/rooms/[roomId]/spectate/route');
});

const made: string[] = [];
afterEach(() => { for (const id of made.splice(0)) gsm.deleteRoom?.(id); });

/** A room that is being played by two people, owned by `tenantId` (directly, or via the session it was created under). */
function room(opts: { game?: string; tenantId?: string; sessionId?: string; state?: string; bot?: boolean } = {}) {
  const n = made.length;
  const first = { id: `a${n}`, socketId: `s-a${n}`, username: `Alice${n}` };
  const second = { id: `b${n}`, socketId: `s-b${n}`, username: `Bob${n}`, ...(opts.bot ? { isBot: true } : {}) };
  const r = gsm.createRoom(opts.game ?? 'chess', 2, first);
  gsm.addPlayerToRoom(r.id, second);
  r.state = opts.state ?? 'playing';
  if (opts.tenantId) r.tenantId = opts.tenantId;
  if (opts.sessionId) gsm.updateGameState(r.id, { sessionId: opts.sessionId });
  made.push(r.id);
  return r;
}

const sessionOf = async (tenantId: string, game = 'chess') => {
  const { session } = await service.createSession({ id: tenantId, name: tenantId }, game, [{ id: 'x', displayName: 'X' }], 'live', 'hosted');
  return session.id as string;
};

describe('spectatableRoomsOf: a tenant sees only its own matches', () => {
  test('rooms of other tenants are never listed, however they are asked for', async () => {
    const mine = room({ tenantId: 'tenant-a' });
    const theirs = room({ tenantId: 'tenant-b' });
    const ids = (await access.spectatableRoomsOf('tenant-a')).map((r: any) => r.id);
    assert.ok(ids.includes(mine.id));
    assert.equal(ids.includes(theirs.id), false, 'tenant B\'s room must not be visible to tenant A');
    const theirIds = (await access.spectatableRoomsOf('tenant-b')).map((r: any) => r.id);
    assert.ok(theirIds.includes(theirs.id) && !theirIds.includes(mine.id));
  });

  test('a room that carries no tenant is owned by the tenant of the session it was created under', async () => {
    const viaSession = room({ sessionId: await sessionOf('tenant-a') });
    assert.ok((await access.spectatableRoomsOf('tenant-a')).some((r: any) => r.id === viaSession.id));
    assert.equal((await access.spectatableRoomsOf('tenant-b')).some((r: any) => r.id === viaSession.id), false);
  });

  test('a room that belongs to nobody (no tenant, no session) is listed for nobody', async () => {
    const orphan = room();
    for (const tenant of ['tenant-a', 'tenant-b', 'undefined', '']) {
      assert.equal((await access.spectatableRoomsOf(tenant)).some((r: any) => r.id === orphan.id), false, `tenant "${tenant}"`);
    }
  });

  test('only live, two-player, human matches of games that can be watched are listed', async () => {
    const good = room({ tenantId: 'tenant-a', game: 'checkers' });
    const waiting = room({ tenantId: 'tenant-a', state: 'waiting' });
    const finished = room({ tenantId: 'tenant-a', state: 'finished' });
    const withBot = room({ tenantId: 'tenant-a', bot: true });
    const pool = room({ tenantId: 'tenant-a', game: 'pool' });
    const ids = (await access.spectatableRoomsOf('tenant-a')).map((r: any) => r.id);
    assert.ok(ids.includes(good.id));
    for (const r of [waiting, finished, withBot, pool]) assert.equal(ids.includes(r.id), false);
  });

  test('the game filter narrows the list, and a game that cannot be watched lists nothing', async () => {
    const chess = room({ tenantId: 'tenant-a', game: 'chess' });
    const ludo = room({ tenantId: 'tenant-a', game: 'ludo' });
    const onlyChess = (await access.spectatableRoomsOf('tenant-a', 'chess')).map((r: any) => r.id);
    assert.ok(onlyChess.includes(chess.id) && !onlyChess.includes(ludo.id));
    assert.deepEqual(await access.spectatableRoomsOf('tenant-a', 'pool'), []);
    assert.deepEqual(await access.spectatableRoomsOf('tenant-a', 'nonsense'), []);
  });
});

describe('the routes need an API key', () => {
  test('GET /v1/rooms with no Authorization header is refused (it used to list every tenant\'s rooms to anyone)', async () => {
    room({ tenantId: 'tenant-a' });
    const res = await roomsRoute.GET(new NextRequest('http://localhost/api/v1/rooms'));
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.equal('rooms' in body, false, 'and no rooms are in the answer');
  });

  test('GET /v1/rooms with something that is not a Bearer key is refused too', async () => {
    const res = await roomsRoute.GET(new NextRequest('http://localhost/api/v1/rooms', { headers: { authorization: 'Basic abc' } }));
    assert.equal(res.status, 401);
  });

  test('POST /v1/rooms/:id/spectate with no key mints nothing', async () => {
    const r = room({ tenantId: 'tenant-a' });
    const res = await spectateRoute.POST(
      new NextRequest(`http://localhost/api/v1/rooms/${r.id}/spectate`, { method: 'POST' }),
      { params: Promise.resolve({ roomId: r.id }) },
    );
    assert.equal(res.status, 401);
    assert.equal((await res.json()).spectatorToken, undefined);
  });
});
