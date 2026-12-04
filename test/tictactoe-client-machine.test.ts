import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RULES_VERSION, applyMove, initialState, status } from '@beta-gamer/tictactoe';
import type { Cell } from '@beta-gamer/tictactoe';
import {
  Action, ClientState, attemptMove, compareRules, initialClientState, isMyTurn, parseBoard, playableCells, reasonText,
  reduce, toTttState, verdictFor,
} from '../src/app/games/tictactoe/_lib/machine';

const X = 'X' as const;
const O = 'O' as const;
const _ = null;
const ME = 'me';
const THEM = 'them';
const players = [{ id: ME, username: 'Me' }, { id: THEM, username: 'Them' }];

function run(state: ClientState, ...actions: Action[]): ClientState {
  return actions.reduce(reduce, state);
}

/** In a started match: I am X (seat 0) and it is my turn unless `mark` says otherwise. */
function started(mark: 'X' | 'O' = 'X', rulesVersion: string | undefined = RULES_VERSION): ClientState {
  const seat = mark === 'X' ? 0 : 1;
  const ps = mark === 'X' ? players : [players[1], players[0]]; // seat order is X first
  const s0 = initialClientState({ playerId: ME, role: 'player' });
  void seat;
  return run(s0, { type: 'connected' }, { type: 'started', payload: { roomId: 'r1', players: ps, board: new Array(9).fill(null), currentTurn: 0, playerId: ME, mark, rulesVersion } });
}

test('a started match: my turn when I hold the first seat, every cell playable', () => {
  const s = started('X');
  assert.equal(s.phase, 'playing');
  assert.equal(isMyTurn(s), true);
  assert.deepEqual(playableCells(s), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  const o = started('O');
  assert.equal(isMyTurn(o), false);
  assert.deepEqual(playableCells(o), []);
});

test('optimistic move: drawn at once, sent once, blocked while in flight', () => {
  const s = started('X');
  const a = attemptMove(s, 4);
  assert.equal(a.send, true);
  assert.equal(a.state.shown[4], X);
  assert.equal(a.state.confirmed[4], null);
  assert.deepEqual(a.state.pending, { cell: 4, mark: X, optimistic: true });
  // second click while the first is unanswered goes nowhere
  const b = attemptMove(a.state, 0);
  assert.equal(b.send, false);
  assert.equal(b.state, a.state);
  assert.deepEqual(playableCells(a.state), []);
});

test('the server confirming the move settles the board', () => {
  const s = run(started('X'), { type: 'move_request', cell: 4 });
  const done = reduce(s, { type: 'move_made', payload: { position: 4, mark: X, board: [_, _, _, _, X, _, _, _, _], currentTurn: 1 } });
  assert.equal(done.pending, null);
  assert.deepEqual(done.confirmed, done.shown);
  assert.equal(done.turnSeat, 1);
  assert.equal(isMyTurn(done), false);
  assert.equal(done.notice, null);
});

test('the opponent moving, then my turn again', () => {
  let s = run(started('X'), { type: 'move_request', cell: 4 }, { type: 'move_made', payload: { board: [_, _, _, _, X, _, _, _, _], currentTurn: 1 } });
  s = reduce(s, { type: 'move_made', payload: { board: [O, _, _, _, X, _, _, _, _], currentTurn: 0 } });
  assert.equal(isMyTurn(s), true);
  assert.equal(s.shown[0], O);
});

test('a server error rolls the optimistic move back and shows the message', () => {
  const s = run(started('X'), { type: 'move_request', cell: 4 }, { type: 'server_error', message: 'Invalid move' });
  assert.equal(s.pending, null);
  assert.deepEqual(s.shown, new Array(9).fill(null));
  assert.equal(s.notice, 'Invalid move');
  assert.equal(isMyTurn(s), true); // still my turn, can try again
});

test('no answer in time rolls the move back; a late answer still wins', () => {
  const sent = run(started('X'), { type: 'move_request', cell: 4 });
  const rolled = reduce(sent, { type: 'move_timeout', cell: 4 });
  assert.equal(rolled.pending, null);
  assert.equal(rolled.shown[4], null);
  assert.match(rolled.notice ?? '', /did not answer/);
  const late = reduce(rolled, { type: 'move_made', payload: { board: [_, _, _, _, X, _, _, _, _], currentTurn: 1 } });
  assert.equal(late.shown[4], X);
  // a timeout for a move that has already been settled does nothing
  const settled = run(sent, { type: 'move_made', payload: { board: [_, _, _, _, X, _, _, _, _], currentTurn: 1 } });
  assert.equal(reduce(settled, { type: 'move_timeout', cell: 4 }), settled);
});

test('a stale snapshot (fewer marks than we already have) is ignored', () => {
  let s = run(started('X'),
    { type: 'move_made', payload: { board: [_, _, _, _, X, _, _, _, _], currentTurn: 1 } },
    { type: 'move_made', payload: { board: [O, _, _, _, X, _, _, _, _], currentTurn: 0 } });
  const stale = reduce(s, { type: 'move_made', payload: { board: [_, _, _, _, X, _, _, _, _], currentTurn: 1 } });
  assert.equal(stale, s);
  s = reduce(s, { type: 'move_made', payload: { board: 'garbage' as unknown as Cell[], currentTurn: 1 } });
  assert.equal(s.confirmed[0], O); // a malformed board changes nothing
});

test('a snapshot that does not contain my move is a rollback with a message', () => {
  const sent = run(started('X'), { type: 'move_request', cell: 4 });
  const s = reduce(sent, { type: 'move_made', payload: { board: [O, _, _, _, _, _, _, _, _], currentTurn: 0 } });
  assert.equal(s.shown[4], null);
  assert.equal(s.notice, 'Your move was not accepted.');
});

test('moves are refused locally by the shared rules: occupied cell, wrong turn, offline', () => {
  const s = run(started('X'), { type: 'move_made', payload: { board: [_, _, _, _, X, _, _, _, _], currentTurn: 0 } }); // pretend it is my turn with 4 taken
  const occ = attemptMove(s, 4);
  assert.equal(occ.send, false);
  assert.equal(occ.state.notice, 'That square is already taken.');
  assert.equal(attemptMove(s, 99).send, false);
  assert.equal(attemptMove(s, 1.5).state.notice, 'That is not a square on the board.');

  const theirs = started('O');
  const wrong = attemptMove(theirs, 0);
  assert.equal(wrong.send, false);
  assert.equal(wrong.state.notice, 'Wait for your turn.');

  const offline = attemptMove(reduce(started('X'), { type: 'disconnected' }), 0);
  assert.equal(offline.send, false);
  assert.match(offline.state.notice ?? '', /offline/i);
});

test('going offline with a move in flight drops it', () => {
  const s = run(started('X'), { type: 'move_request', cell: 4 }, { type: 'disconnected' });
  assert.equal(s.pending, null);
  assert.equal(s.shown[4], null);
  assert.equal(s.connected, false);
});

test('rules major newer on the server: no prediction, still forwards the move, nothing drawn early', () => {
  const s = started('X', '9.0.0');
  assert.equal(s.prediction, false);
  assert.equal(s.rules, 'server_newer');
  const a = attemptMove(s, 4);
  assert.equal(a.send, true);
  assert.equal(a.state.shown[4], null); // not drawn until the server says so
  assert.deepEqual(a.state.pending, { cell: 4, mark: X, optimistic: false });
});

test('compareRules compares majors only and tolerates a missing version', () => {
  assert.equal(compareRules('0.1.0', '0.1.0'), 'same');
  assert.equal(compareRules('0.9.9', '0.1.0'), 'same');
  assert.equal(compareRules('1.0.0', '0.1.0'), 'server_newer');
  assert.equal(compareRules('0.1.0', '2.0.0'), 'client_newer');
  assert.equal(compareRules(undefined, '0.1.0'), 'unknown');
  assert.equal(compareRules('nope', '0.1.0'), 'unknown');
  assert.equal(started('X', undefined).prediction, true); // an older server that sends no version: keep predicting
});

test('game over: outcome, verdict and the winning line from the server', () => {
  const s = run(started('X'),
    { type: 'move_made', payload: { board: [X, X, X, O, O, _, _, _, _], currentTurn: 1 } },
    { type: 'game_over', payload: { winner: ME, reason: 'victory', winningLine: [0, 1, 2] } });
  assert.equal(s.phase, 'over');
  assert.deepEqual(s.outcome, { winnerId: ME, reason: 'victory', winningLine: [0, 1, 2] });
  assert.equal(verdictFor(s), 'win');
  assert.equal(reasonText(s), 'You got three in a row.');
  assert.deepEqual(playableCells(s), []);
});

test('game over without a line in the payload falls back to the line on the board', () => {
  const s = run(started('X'),
    { type: 'move_made', payload: { board: [X, X, X, O, O, _, _, _, _], currentTurn: 1 } },
    { type: 'game_over', payload: { winner: ME, reason: 'victory' } });
  assert.deepEqual(s.outcome?.winningLine, [0, 1, 2]);
});

test('verdicts and reasons for draw, loss, timeout, disconnect and resignation', () => {
  const over = (payload: { winner?: string; reason: string }) => run(started('X'), { type: 'game_over', payload });
  assert.equal(verdictFor(over({ reason: 'draw' })), 'draw');
  assert.equal(verdictFor(over({ winner: THEM, reason: 'victory' })), 'lose');
  assert.equal(reasonText(over({ winner: THEM, reason: 'victory' })), 'Them got three in a row.');
  assert.equal(reasonText(over({ winner: ME, reason: 'afk_timeout' })), 'Your opponent ran out of time.');
  assert.equal(reasonText(over({ winner: THEM, reason: 'afk_timeout' })), 'You ran out of time.');
  assert.equal(reasonText(over({ winner: ME, reason: 'disconnect' })), 'Your opponent left the game.');
  assert.equal(reasonText(over({ winner: THEM, reason: 'resignation' })), 'You resigned.');
  assert.equal(reasonText(over({ winner: ME, reason: 'resignation' })), 'Your opponent resigned.');
});

test('a spectator sees neutral wording and cannot move', () => {
  const s = run(initialClientState({ playerId: 'spectator_1', role: 'spectator' }),
    { type: 'connected' },
    { type: 'spectating', payload: { roomId: 'r1', players, board: [X, _, _, _, O, _, _, _, _], currentTurn: 0, spectatorCount: 2 } });
  assert.equal(s.phase, 'playing');
  assert.equal(s.resuming, false);
  assert.equal(s.spectators, 2);
  assert.equal(isMyTurn(s), false);
  assert.deepEqual(playableCells(s), []);
  assert.equal(attemptMove(s, 8).send, false);
  const done = reduce(s, { type: 'game_over', payload: { winner: THEM, reason: 'victory', winningLine: [2, 5, 8] } });
  assert.equal(verdictFor(done), 'ended');
  assert.equal(reasonText(done), 'Them got three in a row.');
});

test('AFK warning: deadline from the server clock, or from the relative seconds if this clock is far off', () => {
  const s0 = started('X');
  const ok = reduce(s0, { type: 'afk_warning', at: 1_000_000, payload: { playerId: ME, secondsRemaining: 40, expiresAt: 1_040_000 } });
  assert.equal(ok.afk?.deadline, 1_040_000);
  const skewed = reduce(s0, { type: 'afk_warning', at: 1_000_000, payload: { playerId: ME, secondsRemaining: 40, expiresAt: 9_999_999_999 } });
  assert.equal(skewed.afk?.deadline, 1_040_000);
  assert.equal(reduce(ok, { type: 'afk_cleared' }).afk, null);
});

test('opponent offline / online, no duplicates', () => {
  let s = run(started('X'), { type: 'peer_offline', playerId: THEM }, { type: 'peer_offline', playerId: THEM });
  assert.deepEqual(s.offlinePlayers, [THEM]);
  s = reduce(s, { type: 'peer_online', playerId: THEM });
  assert.deepEqual(s.offlinePlayers, []);
});

test('resume: a fresh visit that is not in a match is not shown an error', () => {
  const s = run(initialClientState({ playerId: ME, role: 'player' }), { type: 'connected' });
  assert.equal(s.resuming, true);
  const afterProbe = reduce(s, { type: 'server_error', message: 'Reconnection failed' });
  assert.equal(afterProbe.notice, null);
  const failed = reduce(s, { type: 'resume_failed' });
  assert.equal(failed.resuming, false);
  assert.equal(failed.phase, 'connecting'); // the controller now does what the token is for
});

test('resume: seat restored mid-game, with the AFK countdown', () => {
  const s = run(initialClientState({ playerId: ME, role: 'player' }), { type: 'connected' },
    { type: 'resumed', payload: { roomId: 'r1', players, board: [X, O, _, _, _, _, _, _, _], currentTurn: 0, mark: 'X', rulesVersion: RULES_VERSION, afkWarning: { playerId: ME, expiresAt: 5_000 } } });
  assert.equal(s.phase, 'playing');
  assert.equal(s.resuming, false);
  assert.equal(s.mark, 'X');
  assert.equal(isMyTurn(s), true);
  assert.deepEqual(s.afk, { playerId: ME, deadline: 5_000 });
});

test('resume: a host who reloads before anyone joined goes back to the waiting room', () => {
  const s = run(initialClientState({ playerId: ME, role: 'player', roomCode: 'ABC123' }), { type: 'connected' },
    { type: 'resumed', payload: { roomId: 'r1', players: [players[0]], board: undefined } });
  assert.equal(s.phase, 'waiting');
  assert.deepEqual(s.waiting, { kind: 'host', roomCode: 'ABC123' });
});

test('resume failing in the middle of a match means the match is gone', () => {
  const s = run(started('X'), { type: 'disconnected' }, { type: 'connected' }, { type: 'resume_failed' });
  assert.equal(s.phase, 'closed');
  assert.equal(s.fatal?.code, 'MATCH_OVER');
});

test('refused handshakes: expired and invalid tokens are fatal, network errors are not', () => {
  const base = initialClientState({ playerId: ME, role: 'player' });
  const expired = reduce(base, { type: 'connect_error', code: 'TOKEN_EXPIRED', message: 'unauthorized: invalid or expired session token' });
  assert.equal(expired.phase, 'closed');
  assert.equal(expired.fatal?.code, 'TOKEN_EXPIRED');
  assert.equal(reduce(base, { type: 'connect_error', code: 'TOKEN_INVALID', message: 'x' }).fatal?.code, 'TOKEN_INVALID');
  assert.equal(reduce(base, { type: 'connect_error', message: 'unauthorized: token issued for a different game' }).fatal?.code, 'UNAUTHORIZED');
  const net = reduce(base, { type: 'connect_error', message: 'xhr poll error' });
  assert.equal(net.fatal, null);
  assert.equal(net.phase, 'connecting');
});

test('joining a private room: problems are shown against the waiting room', () => {
  let s = run(initialClientState({ playerId: ME, role: 'player', roomCode: 'ABC123' }), { type: 'connected' }, { type: 'resume_failed' }, { type: 'waiting', kind: 'join', roomCode: 'ABC123' });
  s = reduce(s, { type: 'server_error', message: 'Room not found', code: 'ROOM_NOT_FOUND' });
  assert.equal(s.waiting?.joinProblem, 'not_found');
  assert.equal(s.notice, null);
  s = reduce(s, { type: 'server_error', message: 'Room is full', code: 'ROOM_FULL' });
  assert.equal(s.waiting?.joinProblem, 'full');
});

test('the host sees the room code once the room exists', () => {
  const s = run(initialClientState({ playerId: ME, role: 'player' }), { type: 'waiting', kind: 'host', roomCode: 'ABC123' }, { type: 'room_created', roomId: 'r1', roomCode: 'ABC123' });
  assert.deepEqual(s.waiting, { kind: 'host', roomCode: 'ABC123' });
  assert.equal(s.roomId, 'r1');
});

test('a new game:started replaces everything from the last match', () => {
  const first = run(started('X'), { type: 'game_over', payload: { winner: ME, reason: 'victory', winningLine: [0, 1, 2] } });
  const again = reduce(first, { type: 'started', payload: { roomId: 'r2', players, board: new Array(9).fill(null), currentTurn: 0, mark: 'X', rulesVersion: RULES_VERSION } });
  assert.equal(again.phase, 'playing');
  assert.equal(again.outcome, null);
  assert.equal(again.roomId, 'r2');
});

test('helpers: parseBoard and toTttState', () => {
  assert.equal(parseBoard([]), null);
  assert.equal(parseBoard(new Array(9).fill('Z')), null);
  assert.equal(parseBoard(new Array(10).fill(null)), null);
  assert.deepEqual(parseBoard([X, O, _, _, _, _, _, _, _]), [X, O, _, _, _, _, _, _, _]);
  assert.equal(toTttState([X, _, _, _, _, _, _, _, _]).turn, 'O');
  assert.equal(toTttState([X, O, _, _, _, _, _, _, _]).turn, 'X');
});

test('state stays plain JSON through a whole game, and the reducer never mutates its input', () => {
  let s = started('X');
  const frozen = JSON.stringify(s);
  reduce(s, { type: 'move_request', cell: 0 });
  assert.equal(JSON.stringify(s), frozen);
  // play a full game against the package as the "server"
  let server = initialState();
  const moves = [4, 0, 8, 2, 6, 3, 5, 1, 7];
  for (const cell of moves) {
    const r = applyMove(server, { cell });
    if (!r.ok) break;
    server = r.state;
    s = reduce(s, { type: 'move_made', payload: { board: server.board, currentTurn: server.turn === 'X' ? 0 : 1 } });
    assert.deepEqual(JSON.parse(JSON.stringify(s)), s);
    if (status(server).over) break;
  }
  assert.deepEqual(s.confirmed, server.board);
});
