import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeToken, displayNameFor, entryFor } from '../src/app/games/tictactoe/_lib/token';
import type { TokenClaims } from '../src/app/games/tictactoe/_lib/token';

/** An unsigned JWT-shaped string: the client only reads the payload, the server checks the signature. */
function tokenWith(payload: unknown): string {
  const b64url = (s: string) => Buffer.from(s, 'utf8').toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64url(JSON.stringify(payload))}.signature`;
}

const base = { sessionId: 's1', game: 'tictactoe', mode: 'live', matchType: 'matchmaking', playerId: 'p1', players: [{ id: 'p1', displayName: 'Ada' }] };

function claims(over: Partial<TokenClaims> = {}): TokenClaims {
  const d = decodeToken(tokenWith(base));
  assert.ok(d.ok);
  return { ...d.claims, ...over };
}

test('decodes the claims the page needs', () => {
  const d = decodeToken(tokenWith({ ...base, exp: 123, roomCode: 'ABC123' }));
  assert.ok(d.ok);
  assert.equal(d.claims.playerId, 'p1');
  assert.equal(d.claims.matchType, 'matchmaking');
  assert.equal(d.claims.role, 'player');
  assert.equal(d.claims.roomCode, 'ABC123');
  assert.equal(d.claims.exp, 123);
  assert.deepEqual(d.claims.players, [{ id: 'p1', displayName: 'Ada', isBot: undefined }]);
});

test('a spectator token is a spectator', () => {
  const d = decodeToken(tokenWith({ ...base, role: 'spectator', playerId: 'spectator_1', players: [] }));
  assert.ok(d.ok);
  assert.equal(d.claims.role, 'spectator');
});

test('non-ASCII display names survive base64url decoding', () => {
  const d = decodeToken(tokenWith({ ...base, players: [{ id: 'p1', displayName: 'Zoë 😀 Łukasz' }] }));
  assert.ok(d.ok);
  assert.equal(displayNameFor(d.claims), 'Zoë 😀 Łukasz');
});

test('rejects tokens that are not usable, with the reason', () => {
  assert.deepEqual(decodeToken(''), { ok: false, problem: 'malformed' });
  assert.deepEqual(decodeToken('abc'), { ok: false, problem: 'malformed' });
  assert.deepEqual(decodeToken('a.b.c'), { ok: false, problem: 'malformed' });
  assert.deepEqual(decodeToken('a..c'), { ok: false, problem: 'malformed' });
  assert.deepEqual(decodeToken(tokenWith([1, 2])), { ok: false, problem: 'malformed' });
  assert.deepEqual(decodeToken(tokenWith({ ...base, game: 'chess' })), { ok: false, problem: 'wrong_game' });
  assert.deepEqual(decodeToken(tokenWith({ ...base, playerId: '' })), { ok: false, problem: 'missing_player' });
  const { playerId: _omit, ...noPlayer } = base;
  assert.deepEqual(decodeToken(tokenWith(noPlayer)), { ok: false, problem: 'missing_player' });
});

test('surrounding whitespace is ignored', () => {
  assert.ok(decodeToken(`  ${tokenWith(base)}\n`).ok);
});

test('entry: matchmaking and bot sessions queue', () => {
  assert.deepEqual(entryFor(claims({ matchType: 'matchmaking' })), { kind: 'queue' });
  assert.deepEqual(entryFor(claims({ matchType: 'bot' })), { kind: 'queue' });
});

test('entry: private session, host is first on the roster, the joiner is not', () => {
  const host = claims({ matchType: 'private', roomCode: 'ABC123', players: [{ id: 'p1' }] });
  assert.deepEqual(entryFor(host), { kind: 'host', roomCode: 'ABC123' });
  const joiner = claims({ matchType: 'private', roomCode: 'ABC123', playerId: 'p2', players: [{ id: 'p1' }, { id: 'p2' }] });
  assert.deepEqual(entryFor(joiner), { kind: 'join', roomCode: 'ABC123' });
});

test('entry: private without a room code, and unknown match types, are unsupported', () => {
  assert.equal(entryFor(claims({ matchType: 'private', roomCode: undefined })).kind, 'unsupported');
  assert.equal(entryFor(claims({ matchType: 'whatever' })).kind, 'unsupported');
});

test('entry: hosted waits for the organiser; spectator tokens spectate', () => {
  assert.deepEqual(entryFor(claims({ matchType: 'hosted', roomCode: 'ABC123' })), { kind: 'hosted' });
  assert.deepEqual(entryFor(claims({ role: 'spectator' })), { kind: 'spectate' });
});

test('display name falls back when the roster has none', () => {
  assert.equal(displayNameFor(claims({ players: [] })), 'Player');
  assert.equal(displayNameFor(claims({ players: [{ id: 'p1', displayName: '   ' }] })), 'Player');
  assert.equal(displayNameFor(claims({ players: [{ id: 'p1', displayName: 'x'.repeat(100) }] })).length, 40);
});
