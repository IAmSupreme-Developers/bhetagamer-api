/**
 * A hosted player is shown by NAME, not by id. Katika sends the display name when it creates the session; it rides in the player's
 * game token; the handshake puts it on the verified session; every game registers the connection under it. Before, every game passed the
 * player's id as the name, so screens showed "27" for a player called Leonard.
 */
Object.assign(process.env, { NODE_ENV: 'test' });
process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://localhost:54321';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-key';

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/* eslint-disable @typescript-eslint/no-explicit-any */
let auth: any;
let service: any;
before(async () => {
  auth = await import('../src/lib/socket/session-auth');
  service = await import('../src/lib/gaas/service');
});

const GAMES = ['archery', 'checkers', 'chess', 'chkobe', 'connect4', 'fight-arena', 'football', 'ludo', 'pool', 'tictactoe'];
const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');

/** Runs the real handshake middleware with a real token and returns the session it puts on the socket. */
function handshake(game: string, roster: unknown[], playerId: string): any {
  const token = service.mintSessionToken({ sessionId: 's1', tenantId: 't1', game, mode: 'live', matchType: 'hosted', roster, playerId });
  let middleware: any;
  auth.attachSessionAuth({ name: `/${game}`, use: (fn: unknown) => { middleware = fn; } });
  const socket: any = { id: 'sock-1', data: {}, handshake: { auth: { token } }, on() {}, emit() {} };
  let error: unknown = 'not called';
  middleware(socket, (e?: unknown) => { error = e; });
  assert.equal(error, undefined, `the handshake was refused: ${String(error)}`);
  return socket.data.session;
}

test('the name in the token is the name on the verified session, for every game', () => {
  for (const g of GAMES) {
    const s = handshake(g, [{ id: '27', displayName: 'Leonard' }], '27');
    assert.equal(s.playerId, '27', g);
    assert.equal(s.displayName, 'Leonard', g);
  }
});

test('only this player\'s own entry is read, trimmed, never another seat\'s; a blank or missing name is no name', () => {
  assert.equal(auth.displayNameFromRoster([{ id: '1', displayName: 'Ann' }, { id: '2', displayName: 'Bob' }], '2'), 'Bob');
  assert.equal(auth.displayNameFromRoster([{ id: '1', displayName: 'Ann' }], '2'), undefined);
  assert.equal(auth.displayNameFromRoster([{ id: '2', displayName: '   Bob  ' }], '2'), 'Bob');
  for (const bad of [[{ id: '2', displayName: '' }], [{ id: '2', displayName: '   ' }], [{ id: '2' }], [{ id: '2', displayName: 5 }], [], [null], 'x', null, undefined]) {
    assert.equal(auth.displayNameFromRoster(bad, '2'), undefined, JSON.stringify(bad));
  }
  assert.equal(auth.displayNameFromRoster([{ id: '2', displayName: 'x'.repeat(100) }], '2').length, 60);
  assert.equal(handshake('ludo', [{ id: '27', displayName: '' }], '27').displayName, undefined);
});

test('every game registers a hosted connection under the display name, falling back to the id, and none passes the id twice', () => {
  for (const g of GAMES) {
    const code = src(`src/lib/games/${g}/socket-handlers.ts`);
    assert.match(code, /registerConnection\(connSession\.playerId, socket\.id, connSession\.displayName \?\? connSession\.playerId, connSession\.sessionId\)/, g);
    assert.doesNotMatch(code, /registerConnection\(connSession\.playerId, socket\.id, connSession\.playerId/, `${g} still uses the id as the name`);
  }
  const shared = src('src/lib/games/shared/multi/matchmaking.ts');
  assert.match(shared, /registerConnection\(session\.playerId, socket\.id, session\.displayName \?\? session\.playerId\)/);
  assert.doesNotMatch(shared, /registerConnection\(session\.playerId, socket\.id, session\.playerId\)/);
});

test('no game was left out: every game folder that registers hosted connections is in the list above', () => {
  const dir = join(__dirname, '..', 'src/lib/games');
  const withHosted = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory())
    .map((d) => d.name).filter((n) => { try { return /registerConnection\(connSession\./.test(src(`src/lib/games/${n}/socket-handlers.ts`)); } catch { return false; } });
  assert.deepEqual([...withHosted].sort(), [...GAMES].sort());
});
