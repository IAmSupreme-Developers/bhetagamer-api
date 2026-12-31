/**
 * The rating shown next to a player. Katika knows it (it keeps the Elo ratings) and sends it when it creates the session; it rides in the
 * player's game token; the game server puts it on the player in the room, so both players get both ratings in the usual `game:started`,
 * with no extra request from any phone. Before, every hosted player was given a fixed 1200.
 */
Object.assign(process.env, { NODE_ENV: 'test' });
process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://localhost:54321';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-key';

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/* eslint-disable @typescript-eslint/no-explicit-any */
let auth: any, service: any, players: any, group: any;
before(async () => {
  auth = await import('../src/lib/socket/session-auth');
  service = await import('../src/lib/gaas/service');
  players = await import('../src/lib/gaas/players');
  group = await import('../src/lib/games/shared/multi/group-utils');
});

test('a rating from the tenant is a whole number from 0 to 5000; anything else is dropped, not guessed', () => {
  assert.equal(players.cleanRating(1240), 1240);
  assert.equal(players.cleanRating(1240.6), 1241);
  assert.equal(players.cleanRating(0), 0);
  assert.equal(players.cleanRating(5000), 5000);
  for (const bad of [-1, 5001, NaN, Infinity, '1240', null, undefined, {}, [], true]) assert.equal(players.cleanRating(bad), undefined, String(bad));
});

test('the session request keeps id, name and a good rating, and nothing else the request carried', () => {
  const out = players.playersFromBody([
    { id: 27, displayName: 'Leonard', rating: 1310.2, isBot: true, role: 'admin' },
    { id: '43', rating: 'high' },
    null,
  ]);
  assert.deepEqual(out[0], { id: '27', displayName: 'Leonard', rating: 1310 });
  assert.deepEqual(out[1], { id: '43', displayName: '43' });
  assert.equal(out[2].id, 'undefined');
});

test('the rating rides in the player\'s token and comes out on the verified session, for that player only', () => {
  const roster = [{ id: '27', displayName: 'Leonard', rating: 1310 }, { id: '43', displayName: 'Bot', rating: 1500 }];
  const token = service.mintSessionToken({ sessionId: 's1', tenantId: 't1', game: 'checkers', mode: 'live', matchType: 'hosted', roster, playerId: '27' });
  const payload = service.verifySessionToken(token);
  assert.equal(payload.players.find((p: any) => p.id === '27').rating, 1310);
  assert.equal(auth.ratingFromRoster(payload.players, '27'), 1310);
  assert.equal(auth.ratingFromRoster(payload.players, '43'), 1500);
  assert.equal(auth.ratingFromRoster(payload.players, '99'), undefined);
  for (const bad of [null, undefined, 'x', [], [{ id: '27' }], [{ id: '27', rating: 'x' }], [{ id: '27', rating: -5 }]]) assert.equal(auth.ratingFromRoster(bad, '27'), undefined, JSON.stringify(bad));
});

test('a matched room gives each player the rating from their own verified session, and 1200 when there is none', () => {
  const sockets: Record<string, any> = {
    a: { data: { session: { playerId: '27', rating: 1310 } } },
    b: { data: { session: { playerId: '43' } } },
  };
  const ns: any = { sockets: { get: (id: string) => sockets[id] } };
  const mg = (pid: string, sid: string) => ({ id: pid, rating: 1, createdAt: 0, players: [{ playerId: pid, socketId: sid, username: `n${pid}`, rating: 1, sessionId: 's' }] });
  const out = group.buildMatchPayload([mg('27', 'a'), mg('43', 'b')], ns);
  assert.deepEqual(out.players.map((p: any) => [p.id, p.elo]), [['27', 1310], ['43', 1200]]);
  const gone = group.buildMatchPayload([mg('27', 'zzz')], ns);
  assert.equal(gone.players[0].elo, 1200, 'a player whose socket is already gone still gets the usual start rating');
});

test('the route builds its players through the same cleaner, and the token keeps the rating', () => {
  const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
  assert.match(read('src/app/v1/sessions/route.ts'), /playersFromBody\(body\.players\)/);
  assert.match(read('src/lib/gaas/service.ts'), /\{ id, displayName, rating, isBot, difficulty, botType \}/);
  assert.match(read('src/lib/games/shared/multi/group-utils.ts'), /\(s \? requireSession\(s\)\?\.rating : undefined\) \?\? 1200/);
});

test('the real handshake puts the token\'s rating on the verified session, and none when the token has none', () => {
  const shake = (roster: unknown[], playerId: string): any => {
    const token = service.mintSessionToken({ sessionId: 's1', tenantId: 't1', game: 'checkers', mode: 'live', matchType: 'hosted', roster, playerId });
    let middleware: any;
    auth.attachSessionAuth({ name: '/checkers', use: (fn: unknown) => { middleware = fn; } });
    const socket: any = { id: 'sock-1', data: {}, handshake: { auth: { token } }, on() {}, emit() {} };
    let error: unknown = 'not called';
    middleware(socket, (e?: unknown) => { error = e; });
    assert.equal(error, undefined);
    return socket.data.session;
  };
  assert.equal(shake([{ id: '27', displayName: 'Leonard', rating: 1310 }], '27').rating, 1310);
  assert.equal(shake([{ id: '27', displayName: 'Leonard' }], '27').rating, undefined);
  assert.equal(shake([{ id: '27', displayName: 'Leonard', rating: 99999 }], '27').rating, undefined, 'a rating out of range is not trusted');
});
