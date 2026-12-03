/**
 * The socket security rules, run against the REAL handlers with fake sockets: who may spectate and what a spectator is sent,
 * that seat ids never reach clients, that nobody can act under another player's id, and that a chess draw needs a real offer.
 * No network, database or Redis: only the room manager is real.
 */
Object.assign(process.env, { NODE_ENV: 'test' });   // (Object.assign: Next's typings make NODE_ENV read-only)
process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://localhost:54321';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-key';

import { test, describe, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { FakeSocket, FakeNamespace, sessionFor } from './helpers/fake-socket';

/* eslint-disable @typescript-eslint/no-explicit-any */
let gsm: any;
let base: any;        // games/shared/multi/socket-base
let auth: any;        // socket/session-auth
let service: any;     // gaas/service
let chessControl: any;
let chessMatchmaking: any;

before(async () => {
  ({ gameStateManager: gsm } = await import('../src/lib/game-engine-multi/GameStateManager'));
  base = await import('../src/lib/games/shared/multi/socket-base');
  auth = await import('../src/lib/socket/session-auth');
  service = await import('../src/lib/gaas/service');
  chessControl = await import('../src/lib/games/chess/handlers/game-control');
  chessMatchmaking = await import('../src/lib/games/chess/handlers/matchmaking');
});

const SESSION = 'sess-1';

/** A two-player room that is being played, with the seat records the server keeps (socket ids, bot markers and all). */
function playingRoom(gameType = 'ludo', extraGameData: Record<string, unknown> = {}) {
  const p1 = { id: 'p1', socketId: 'sock-1', username: 'Ann', elo: 1200, color: 'red', isBot: false };
  const p2 = { id: '43', socketId: 'sock-2', username: 'JUSTin', elo: 1300, color: 'blue', isBot: true, difficulty: 'hard', botId: 'bot1' };
  const room = gsm.createRoom(gameType, 2, p1);
  gsm.addPlayerToRoom(room.id, p2);
  room.state = 'playing';
  gsm.updateGameState(room.id, { sessionId: SESSION, board: [[0, 1], [2, 3]], ...extraGameData });
  return { room, p1, p2 };
}

const leaks = (payload: unknown) => ['socketId', 'sock-1', 'sock-2', 'isBot', 'difficulty', 'botId', 'bot1'].filter((s) => JSON.stringify(payload).includes(s));

const created: string[] = [];
afterEach(() => { for (const id of created.splice(0)) gsm.deleteRoom?.(id); });
function track<T extends { room: { id: string } }>(r: T): T { created.push(r.room.id); return r; }

// ── requireOwnPlayerId / seats ───────────────────────────────────────────────────────────────────

describe('requireOwnPlayerId: an event may only name this socket\'s own player', () => {
  test('the token\'s own id passes, silently', () => {
    const s = new FakeSocket('x', sessionFor('p1', SESSION));
    assert.equal(auth.requireOwnPlayerId(s, 'p1'), true);
    assert.deepEqual(s.sent, []);
  });

  test('someone else\'s id is refused with the standard error', () => {
    const s = new FakeSocket('x', sessionFor('p1', SESSION));
    assert.equal(auth.requireOwnPlayerId(s, 'p2'), false);
    assert.deepEqual(s.last('error'), { message: 'playerId not recognized for this session', code: 'PLAYER_NOT_IN_SESSION' });
  });

  test('a missing or empty id is refused too, and a numeric id is compared as text (Katika ids are numbers)', () => {
    const s = new FakeSocket('x', sessionFor('43', SESSION));
    assert.equal(auth.requireOwnPlayerId(s, undefined), false);
    assert.equal(auth.requireOwnPlayerId(s, ''), false);
    assert.equal(auth.requireOwnPlayerId(s, 43), true);
    assert.equal(auth.requireOwnPlayerId(new FakeSocket('y'), 'p1'), false, 'a socket with no session at all');
  });
});

// ── spectating ───────────────────────────────────────────────────────────────────────────────────

describe('game:spectate', () => {
  function watch(sessionId = SESSION, id = 'viewer-1') {
    const socket = new FakeSocket(id, sessionFor(`spectator_${id}`, sessionId, 'spectator'));
    const ns = new FakeNamespace();
    return { socket, ns };
  }

  test('a viewer with a token for THIS session joins and is sent the public game state, with the game\'s own join state', async () => {
    const { room } = track(playingRoom('ludo'));
    const { socket, ns } = watch();
    base.registerSpectatorHandlers(socket, ns, () => ({ state: { turn: 1 }, rules: { dice: 6 } }));
    await socket.fire('game:spectate', { roomId: room.id, username: 'Sam' });

    const joined = socket.last('game:spectate:joined');
    assert.ok(joined, 'joined');
    assert.equal(joined.roomId, room.id);
    assert.deepEqual(joined.state, { turn: 1 });
    assert.deepEqual(joined.rules, { dice: 6 });
    assert.equal(joined.spectatorCount, 1);
    assert.deepEqual(joined.players.map((p: any) => p.id), ['p1', '43']);
    assert.ok(socket.rooms.has(room.id), 'and now receives the room\'s broadcasts');
  });

  test('the players list a viewer gets has no socket ids and no bot markers', async () => {
    const { room } = track(playingRoom('ludo'));
    const { socket, ns } = watch();
    base.registerSpectatorHandlers(socket, ns);
    await socket.fire('game:spectate', { roomId: room.id, username: 'Sam' });
    assert.deepEqual(leaks(socket.last('game:spectate:joined')), []);
  });

  test('a token for another session cannot watch this room (knowing the room id is not enough)', async () => {
    const { room } = track(playingRoom('ludo'));
    const { socket, ns } = watch('some-other-session');
    base.registerSpectatorHandlers(socket, ns);
    await socket.fire('game:spectate', { roomId: room.id, username: 'Eve' });
    assert.equal(socket.last('game:spectate:joined'), undefined);
    assert.deepEqual(socket.errors(), ['Not authorized to spectate this session']);
    assert.equal(room.spectators.length, 0);
  });

  test('a seated player cannot "spectate" their own match', async () => {
    const { room } = track(playingRoom('ludo'));
    const socket = new FakeSocket('sock-1', sessionFor('p1', SESSION));
    base.registerSpectatorHandlers(socket, new FakeNamespace());
    await socket.fire('game:spectate', { roomId: room.id, username: 'Ann' });
    assert.deepEqual(socket.errors(), ['Players cannot spectate their own match']);
  });

  test('viewers are counted, never named: the count goes to everyone in the room, and leaving lowers it', async () => {
    const { room } = track(playingRoom('ludo'));
    const { socket, ns } = watch();
    base.registerSpectatorHandlers(socket, ns);
    await socket.fire('game:spectate', { roomId: room.id, username: 'Sam' });
    assert.deepEqual(ns.sentTo(room.id, 'spectators:count').at(-1), { roomId: room.id, count: 1 });
    await socket.fire('game:spectate:leave');
    assert.deepEqual(socket.last('game:spectate:left'), { roomId: room.id });
    assert.deepEqual(ns.sentTo(room.id, 'spectators:count').at(-1), { roomId: room.id, count: 0 });
    assert.equal(room.spectators.length, 0);
    assert.equal(socket.rooms.has(room.id), false);
    for (const c of ns.all('spectators:count')) assert.deepEqual(Object.keys(c).sort(), ['count', 'roomId']);
  });

  test('watching twice replaces the entry instead of adding a second one', async () => {
    const { room } = track(playingRoom('ludo'));
    const { socket, ns } = watch();
    base.registerSpectatorHandlers(socket, ns);
    await socket.fire('game:spectate', { roomId: room.id, username: 'Sam' });
    await socket.fire('game:spectate', { roomId: room.id, username: 'Sam' });
    assert.equal(room.spectators.length, 1);
  });
});

describe('a spectator token is read-only', () => {
  function connect(token: string, gameNamespace = '/ludo') {
    let middleware: ((socket: any, next: (e?: Error) => void) => void) | undefined;
    auth.attachSessionAuth({ name: gameNamespace, use: (fn: any) => { middleware = fn; } } as any);
    const socket = new FakeSocket('conn-1');
    socket.handshake.auth = { token };
    let error: Error | undefined;
    middleware!(socket, (e) => { error = e; });
    return { socket, error };
  }

  const spectatorToken = () => service.mintSpectatorToken({ sessionId: SESSION, tenantId: 'tenant-a', game: 'ludo', mode: 'live', matchType: 'hosted' });
  const playerToken = () => service.mintSessionToken({ sessionId: SESSION, tenantId: 'tenant-a', game: 'ludo', mode: 'live', matchType: 'hosted', roster: [], playerId: 'p1' });

  test('the token says spectator, and the socket gets a throwaway id that is no player', () => {
    const { socket, error } = connect(spectatorToken());
    assert.equal(error, undefined);
    assert.equal(socket.data.session.role, 'spectator');
    assert.match(socket.data.session.playerId, /^spectator_/);
    assert.equal(auth.isAuthorizedPlayer(socket, socket.data.session.playerId), false, 'not even its own id counts as a player');
    assert.equal(auth.requireOwnPlayerId(socket, socket.data.session.playerId), false);
  });

  test('only game:spectate and game:spectate:leave get through; moves, resigns, draws and queueing are dropped', () => {
    const { socket } = connect(spectatorToken());
    assert.equal(socket.passesGates('game:spectate', {}), true);
    assert.equal(socket.passesGates('game:spectate:leave'), true);
    for (const event of ['game:move', 'game:resign', 'game:draw:accept', 'game:draw:offer', 'ludo:roll', 'matchmaking:join', 'matchmaking:leave', 'game:reconnect', 'hosted:create']) {
      assert.equal(socket.passesGates(event, {}), false, `${event} must be dropped`);
    }
  });

  test('a player token is unchanged: role "player", no gate', () => {
    const { socket } = connect(playerToken());
    assert.equal(socket.data.session.role, 'player');
    assert.equal(socket.gates.length, 0);
    assert.equal(auth.isAuthorizedPlayer(socket, 'p1'), true);
  });

  test('a token for another game is refused at the handshake', () => {
    const { error } = connect(spectatorToken(), '/chess');
    assert.match(error!.message, /different game/);
  });
});

// ── what players are sent ────────────────────────────────────────────────────────────────────────

describe('players lists sent to clients', () => {
  test('game:reconnected carries no socket ids or bot markers, and rebinds the seat to the new socket', async () => {
    const { room, p1 } = track(playingRoom('ludo'));
    const socket = new FakeSocket('sock-NEW', sessionFor('p1', SESSION));
    base.registerBaseHandlers(socket, new FakeNamespace(), 'ludo', () => {});
    await socket.fire('game:reconnect', { playerId: 'p1' });
    const payload = socket.last('game:reconnected');
    assert.ok(payload, 'reconnected');
    assert.deepEqual(leaks(payload), []);
    assert.equal(room.players.find((p: any) => p.id === 'p1').socketId, 'sock-NEW', 'the server still tracks the socket');
    assert.equal(p1.id, 'p1');
  });

  test('player:disconnected says which PLAYER left, not which socket', async () => {
    const { room } = track(playingRoom('ludo'));
    const socket = new FakeSocket('sock-1', sessionFor('p1', SESSION));
    const ns = new FakeNamespace();
    base.registerBaseHandlers(socket, ns, 'ludo', () => {});
    await socket.fire('disconnect');
    assert.deepEqual(ns.sentTo(room.id, 'player:disconnected'), [{ playerId: 'p1' }]);
    assert.equal(JSON.stringify(ns.all('player:disconnected')).includes('sock-1'), false);
    gsm.handleReconnect('p1', 'sock-1'); // clears the 60 s reconnect timer this started
  });
});

// ── chess draws ──────────────────────────────────────────────────────────────────────────────────

describe('chess: game:draw:accept', () => {
  const CHESS_DATA = { fen: 'start', pgn: '', isCheck: false, isCheckmate: false, isDraw: false, isStalemate: false, playerTimers: {}, lastMoveTime: 0, afkTimeoutEnabled: false };

  function chessGame() {
    const r = track(playingRoom('chess', CHESS_DATA));
    const ns = new FakeNamespace();
    const over: any[] = [];
    const sock1 = new FakeSocket('sock-1', sessionFor('p1', SESSION));
    const sock2 = new FakeSocket('sock-2', sessionFor('43', SESSION));
    const stranger = new FakeSocket('sock-9', sessionFor('p9', SESSION)); // a valid token for a game, but no seat in THIS room
    for (const s of [sock1, sock2, stranger]) chessControl.registerGameControlHandlers(s, ns, (roomId: string, payload: any) => over.push({ roomId, ...payload }));
    return { ...r, ns, over, sock1, sock2, stranger };
  }

  test('with no offer, nobody can end the game as a draw (a losing player could "accept" and take their stake back)', async () => {
    const g = chessGame();
    await g.sock2.fire('game:draw:accept', { roomId: g.room.id });
    assert.deepEqual(g.sock2.errors(), ['There is no draw offer to accept']);
    assert.deepEqual(g.over, []);
    assert.equal(g.room.state, 'playing');
  });

  test('a socket with no seat in the room cannot end it, even with a valid token', async () => {
    const g = chessGame();
    await g.sock1.fire('game:draw:offer', { roomId: g.room.id, playerId: 'p1' });
    await g.stranger.fire('game:draw:accept', { roomId: g.room.id });
    assert.deepEqual(g.stranger.errors(), ['Not your seat']);
    assert.deepEqual(g.over, []);
    assert.equal(g.room.state, 'playing');
  });

  test('you cannot offer a draw for someone else\'s seat', async () => {
    const g = chessGame();
    await g.sock2.fire('game:draw:offer', { roomId: g.room.id, playerId: 'p1' });
    assert.deepEqual(g.sock2.errors(), ['Not your seat']);
    assert.equal(g.room.gameData.drawOffer, undefined);
  });

  test('the normal flow still works: one player offers, the other accepts, the game ends as a draw by agreement', async () => {
    const g = chessGame();
    await g.sock1.fire('game:draw:offer', { roomId: g.room.id, playerId: 'p1' });
    assert.deepEqual(g.ns.sentTo('sock-2', 'game:draw:offered'), [{ by: 'p1' }], 'the opponent is told');
    await g.sock2.fire('game:draw:accept', { roomId: g.room.id });
    assert.deepEqual(g.sock2.errors(), []);
    assert.equal(g.over.length, 1);
    assert.equal(g.over[0].reason, 'draw by agreement');
    assert.equal(g.room.state, 'finished');
  });

  test('the player who offered cannot accept their own offer', async () => {
    const g = chessGame();
    await g.sock1.fire('game:draw:offer', { roomId: g.room.id, playerId: 'p1' });
    await g.sock1.fire('game:draw:accept', { roomId: g.room.id });
    assert.deepEqual(g.sock1.errors(), ['You cannot accept your own draw offer']);
    assert.deepEqual(g.over, []);
  });

  test('an offer lapses once the other player has moved on', async () => {
    const g = chessGame();
    await g.sock1.fire('game:draw:offer', { roomId: g.room.id, playerId: 'p1' });
    g.room.moveHistory.push({ san: 'e4' }, { san: 'e5' });
    await g.sock2.fire('game:draw:accept', { roomId: g.room.id });
    assert.deepEqual(g.sock2.errors(), ['That draw offer has expired']);
    assert.deepEqual(g.over, []);
  });

  test('a finished game cannot be drawn again', async () => {
    const g = chessGame();
    await g.sock1.fire('game:draw:offer', { roomId: g.room.id, playerId: 'p1' });
    await g.sock2.fire('game:draw:accept', { roomId: g.room.id });
    await g.sock2.fire('game:draw:accept', { roomId: g.room.id });
    assert.equal(g.over.length, 1, 'ended once');
  });
});

// ── joining and leaving the queue ────────────────────────────────────────────────────────────────

describe('queueing: an event may only name this socket\'s own player (chess handlers)', () => {
  function queueing() {
    const calls: any[][] = [];
    const matchmaker = {
      joinQueue: (...a: any[]) => calls.push(['join', ...a]),
      leaveQueue: (...a: any[]) => calls.push(['leave', ...a]),
      leaveQueueBySocketId: (...a: any[]) => calls.push(['leaveBySocket', ...a]),
    };
    const socket = new FakeSocket('sock-1', sessionFor('p1', SESSION));
    chessMatchmaking.registerMatchmakingHandlers(socket, new FakeNamespace(), matchmaker);
    return { socket, calls };
  }

  test('leaving someone else\'s place in the queue is refused', async () => {
    const { socket, calls } = queueing();
    await socket.fire('matchmaking:leave', { playerId: 'p2' });
    assert.equal(socket.last('error').code, 'PLAYER_NOT_IN_SESSION');
    assert.deepEqual(calls, []);
  });

  test('leaving your own place works', async () => {
    const { socket, calls } = queueing();
    await socket.fire('matchmaking:leave', { playerId: 'p1' });
    assert.deepEqual(calls, [['leave', 'chess', 'p1']]);
    assert.ok(socket.last('matchmaking:left') !== undefined || socket.sent.some((m) => m.event === 'matchmaking:left'));
  });

  test('joining a group as someone else is refused; as yourself it is queued', async () => {
    const { socket, calls } = queueing();
    await socket.fire('matchmaking:join_group', { username: 'Eve', playerId: 'p2', groupId: 'g1' });
    assert.equal(calls.length, 0);
    assert.equal(socket.last('error').code, 'PLAYER_NOT_IN_SESSION');
    await socket.fire('matchmaking:join_group', { username: 'Ann', playerId: 'p1', groupId: 'g1' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], 'join');
  });

  test('joining the queue as someone else is refused', async () => {
    const { socket, calls } = queueing();
    await socket.fire('matchmaking:join', { username: 'Eve', playerId: 'p2' });
    assert.equal(calls.length, 0);
    assert.equal(socket.last('error').code, 'PLAYER_NOT_IN_SESSION');
  });
});
