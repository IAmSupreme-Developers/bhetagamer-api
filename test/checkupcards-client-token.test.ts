import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeToken, displayNameFor, entryFor } from '../src/app/games/checkupcards/_lib/token';
import type { TokenClaims } from '../src/app/games/checkupcards/_lib/token';

const b64url = (s: string) => Buffer.from(s, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const tokenFor = (payload: unknown) => `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify(payload))}.sig`;
const base = { sessionId: 's1', game: 'chkobe', playerId: 'me', matchType: 'matchmaking', players: [{ id: 'me', displayName: 'Ada' }] };

test('decodes the claims the page needs: the token\'s game is chkobe (the page is called checkupcards)', () => {
  const r = decodeToken(tokenFor({ ...base, roomCode: 'ABC123', mode: 'test', exp: 123 }));
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.claims.game, 'chkobe');
  assert.equal(r.claims.playerId, 'me');
  assert.equal(r.claims.role, 'player');
  assert.equal(r.claims.roomCode, 'ABC123');
  assert.equal(r.claims.mode, 'test');
  assert.deepEqual(r.claims.players, [{ id: 'me', displayName: 'Ada', isBot: undefined }]);
});

test('a spectator token is a spectator', () => {
  const r = decodeToken(tokenFor({ ...base, role: 'spectator' }));
  assert.ok(r.ok && r.claims.role === 'spectator');
});

test('tokens for other games, or without a player, or that are not tokens, are refused with the reason', () => {
  assert.deepEqual(decodeToken(tokenFor({ ...base, game: 'tictactoe' })), { ok: false, problem: 'wrong_game' });
  assert.deepEqual(decodeToken(tokenFor({ ...base, game: 'checkupcards' })), { ok: false, problem: 'wrong_game' });
  assert.deepEqual(decodeToken(tokenFor({ ...base, playerId: '' })), { ok: false, problem: 'missing_player' });
  assert.deepEqual(decodeToken('nope'), { ok: false, problem: 'malformed' });
  assert.deepEqual(decodeToken('a.b'), { ok: false, problem: 'malformed' });
  assert.deepEqual(decodeToken('a..c'), { ok: false, problem: 'malformed' });
  assert.deepEqual(decodeToken(`a.${b64url('[]')}.c`), { ok: false, problem: 'malformed' });
  assert.deepEqual(decodeToken(`a.${b64url('{not json')}.c`), { ok: false, problem: 'malformed' });
});

test('surrounding whitespace is ignored and non-ASCII display names survive', () => {
  const r = decodeToken(`  ${tokenFor({ ...base, players: [{ id: 'me', displayName: 'Zoë 😀' }] })}\n`);
  assert.ok(r.ok);
  if (r.ok) assert.equal(displayNameFor(r.claims), 'Zoë 😀');
});

const c = (over: Partial<TokenClaims>): TokenClaims => ({ sessionId: 's', game: 'chkobe', mode: 'live', matchType: 'matchmaking', playerId: 'me', role: 'player', players: [{ id: 'me', displayName: 'Ada' }], ...over });

test('entry: matchmaking and bot sessions queue; hosted waits; spectators spectate', () => {
  assert.deepEqual(entryFor(c({ matchType: 'matchmaking' })), { kind: 'queue' });
  assert.deepEqual(entryFor(c({ matchType: 'bot' })), { kind: 'queue' });
  assert.deepEqual(entryFor(c({ matchType: 'hosted' })), { kind: 'hosted' });
  assert.deepEqual(entryFor(c({ role: 'spectator' })), { kind: 'spectate' });
});

test('entry: a private session, the host (first on the roster) creates the room and the others join it', () => {
  const roster = [{ id: 'host', displayName: 'Hal' }, { id: 'me', displayName: 'Ada' }];
  assert.deepEqual(entryFor(c({ matchType: 'private', roomCode: 'ABC123', playerId: 'host', players: roster })), { kind: 'host', roomCode: 'ABC123' });
  assert.deepEqual(entryFor(c({ matchType: 'private', roomCode: 'ABC123', playerId: 'me', players: roster })), { kind: 'join', roomCode: 'ABC123' });
});

test('entry: private without a room code, and unknown match types, are unsupported', () => {
  assert.equal(entryFor(c({ matchType: 'private' })).kind, 'unsupported');
  assert.equal(entryFor(c({ matchType: 'weird' })).kind, 'unsupported');
});

test('the display name falls back when the roster has none', () => {
  assert.equal(displayNameFor(c({ players: [] })), 'Player');
  assert.equal(displayNameFor(c({ players: [{ id: 'me', displayName: '   ' }] })), 'Player');
  assert.equal(displayNameFor(c({ players: [{ id: 'me', displayName: 'x'.repeat(80) }] })).length, 40);
});
