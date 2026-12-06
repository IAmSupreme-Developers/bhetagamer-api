import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeToken, displayNameFor, entryFor } from '../src/app/games/ludo/_lib/token';

function token(claims: object): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(claims)}.sig`;
}
const base = { sessionId: 's1', playerId: 'p0', game: 'ludo', mode: 'test', matchType: 'matchmaking', role: 'player', players: [{ id: 'p0', displayName: 'Ann' }] };

test('a Ludo token decodes into the claims the page needs', () => {
  const r = decodeToken(token(base));
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.claims.game, 'ludo');
    assert.equal(r.claims.playerId, 'p0');
    assert.equal(r.claims.role, 'player');
  }
});

test('a token for another game is refused with a reason, not decoded', () => {
  assert.deepEqual(decodeToken(token({ ...base, game: 'tictactoe' })), { ok: false, problem: 'wrong_game' });
});

test('garbage is refused: not three parts, not JSON, missing claims', () => {
  for (const bad of ['', 'abc', 'a.b', 'a.b.c', token({}), token({ game: 'ludo' })]) {
    assert.equal(decodeToken(bad).ok, false, bad);
  }
});

test('surrounding whitespace is ignored; non-ASCII display names survive', () => {
  const r = decodeToken(`  ${token({ ...base, players: [{ id: 'p0', displayName: 'Zoë 日本' }] })}\n`);
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(displayNameFor(r.claims), 'Zoë 日本');
});

test('entry: matchmaking and bot sessions queue; hosted waits; spectator tokens spectate', () => {
  const claimsOf = (o: object) => { const r = decodeToken(token({ ...base, ...o })); assert.equal(r.ok, true); return (r as any).claims; };
  assert.equal(entryFor(claimsOf({ matchType: 'matchmaking' })).kind, 'queue');
  assert.equal(entryFor(claimsOf({ matchType: 'bot' })).kind, 'queue');
  assert.equal(entryFor(claimsOf({ matchType: 'hosted' })).kind, 'hosted');
  assert.equal(entryFor(claimsOf({ role: 'spectator' })).kind, 'spectate');
  assert.equal(entryFor(claimsOf({ matchType: 'weird' })).kind, 'unsupported');
});

test('entry: a private session: the first on the roster hosts, the others join by code; no code is a dead end', () => {
  const players = [{ id: 'p0', displayName: 'Ann' }, { id: 'p1', displayName: 'Bob' }];
  const claimsOf = (o: object) => (decodeToken(token({ ...base, matchType: 'private', players, ...o })) as any).claims;
  assert.deepEqual(entryFor(claimsOf({ playerId: 'p0', roomCode: 'ABC123' })), { kind: 'host', roomCode: 'ABC123' });
  assert.deepEqual(entryFor(claimsOf({ playerId: 'p1', roomCode: 'ABC123' })), { kind: 'join', roomCode: 'ABC123' });
  assert.equal(entryFor(claimsOf({ playerId: 'p1' })).kind, 'unsupported');
});

test('the display name falls back to "Player" when the roster has none', () => {
  const r: any = decodeToken(token({ ...base, players: [] }));
  assert.equal(displayNameFor(r.claims), 'Player');
});
