/**
 * A regression guard, not a behaviour test: it reads every game's socket handlers and fails if an event that names a player (or
 * acts on a player's behalf) has no ownership check. A new game, or a new event, cannot quietly reintroduce the hole that let any
 * connected socket move, resign, draw or queue as someone else.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const GAMES_DIR = path.join(__dirname, '..', 'src', 'lib', 'games');

// any of these counts as "this handler proves who is asking"
const GUARD = /ownsSeat\(|isAuthorizedPlayer\(|requireOwnPlayerId\(|socketId !== socket\.id|seatOfSocket\(/;

// events whose payload names a player: they must name THIS socket's own player (only checked when the handler reads data.playerId)
const NAMES_A_PLAYER = new Set(['matchmaking:join', 'matchmaking:join_group', 'matchmaking:leave', 'private:create', 'private:join', 'hosted:create']);
// events that act for a player once a game is running
const ACTS_FOR_A_PLAYER = new Set([
  'game:move', 'archery:shoot', 'chkobe:play', 'chkobe:draw', 'ludo:roll', 'ludo:move', 'pool:shot',
  'game:resign', 'game:draw:offer', 'game:draw:accept',
]);

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? sourceFiles(p) : /\.ts$/.test(e.name) ? [p] : [];
  });
}

interface Handler { file: string; event: string; body: string }

function handlers(): Handler[] {
  const out: Handler[] = [];
  for (const file of sourceFiles(GAMES_DIR)) {
    const text = fs.readFileSync(file, 'utf8');
    const starts = [...text.matchAll(/socket\.on\('([^']+)'/g)];
    starts.forEach((m, i) => {
      const end = i + 1 < starts.length ? starts[i + 1].index! : text.length;
      out.push({ file: path.relative(GAMES_DIR, file).replace(/\\/g, '/'), event: m[1], body: text.slice(m.index!, end) });
    });
  }
  return out;
}

const all = handlers();

describe('socket handlers prove who is asking', () => {
  test('the scan really found the handlers (so a pass means something)', () => {
    assert.ok(all.length > 60, `found only ${all.length} handlers`);
    const events = new Set(all.map((h) => h.event));
    for (const e of ['game:move', 'chkobe:play', 'ludo:roll', 'archery:shoot', 'pool:shot', 'game:draw:accept', 'matchmaking:leave', 'private:join']) {
      assert.ok(events.has(e), `no handler found for ${e}`);
    }
  });

  test('every event that acts for a player checks that this socket holds that seat', () => {
    const unguarded = all.filter((h) => ACTS_FOR_A_PLAYER.has(h.event) && !GUARD.test(h.body)).map((h) => `${h.event} in ${h.file}`);
    assert.deepEqual(unguarded, [], 'these handlers act for a player without checking who is asking');
  });

  test('every join / leave / create that names a player checks it is this socket\'s own player', () => {
    const unguarded = all
      .filter((h) => NAMES_A_PLAYER.has(h.event) && /data\.playerId/.test(h.body) && !GUARD.test(h.body))
      .map((h) => `${h.event} in ${h.file}`);
    assert.deepEqual(unguarded, [], 'these handlers let a socket queue, dequeue or take a seat under another player\'s id');
  });

  test('no handler sends a room\'s raw player list to clients (players go through publicPlayers)', () => {
    const raw = [];
    for (const file of sourceFiles(GAMES_DIR)) {
      const text = fs.readFileSync(file, 'utf8');
      // "players: room.players" inside a payload leaks each seat's socket id (and bot markers). startGame({ players: room.players, sockets }) is
      // internal, and "room.players.map(...)" is already a projection.
      for (const m of text.matchAll(/^(?!.*startGame\()[^\n]*\bplayers: room\.players(?![.\w])[^\n]*$/gm)) raw.push(`${path.relative(GAMES_DIR, file)}: ${m[0].trim().slice(0, 90)}`);
    }
    assert.deepEqual(raw, []);
  });

  test('no payload carries a socket id to clients', () => {
    const found = [];
    for (const file of sourceFiles(GAMES_DIR)) {
      const text = fs.readFileSync(file, 'utf8');
      // a "socketId" KEY in an emitted object (a lookup like p.socketId === socket.id is fine)
      for (const m of text.matchAll(/\.emit\([^\n]*\{[^\n]*\bsocketId\s*[:,}][^\n]*\}/g)) found.push(`${path.relative(GAMES_DIR, file)}: ${m[0].slice(0, 100)}`);
    }
    assert.deepEqual(found, []);
  });
});
