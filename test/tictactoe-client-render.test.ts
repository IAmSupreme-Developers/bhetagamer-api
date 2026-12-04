import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RULES_VERSION } from '@beta-gamer/tictactoe';
import { GameView } from '../src/app/games/tictactoe/_components/GameView';
import type { GameActions } from '../src/app/games/tictactoe/_components/GameView';
import { Board } from '../src/app/games/tictactoe/_components/Board';
import { Practice } from '../src/app/games/tictactoe/_components/Practice';
import { Action, ClientState, initialClientState, reduce } from '../src/app/games/tictactoe/_lib/machine';

const _ = null;
const X = 'X' as const;
const O = 'O' as const;
const players = [{ id: 'me', username: 'Ada' }, { id: 'them', username: 'Bob' }];
const noop = () => {};
const actions: GameActions = { play: noop, resign: noop, leaveQueue: noop, findMatch: noop, retryJoin: noop, dismissNotice: noop };

// The inline <style> block mentions attribute selectors (data-playable="true" ...); drop it so counts see only real markup.
const html = (state: ClientState) => renderToStaticMarkup(createElement(GameView, { state, actions })).replace(/<style>[\s\S]*?<\/style>/, '');
const run = (s: ClientState, ...a: Action[]) => a.reduce(reduce, s);
const fresh = () => initialClientState({ playerId: 'me', role: 'player', roomCode: 'ABC123' });
const playing = (board: unknown[] = new Array(9).fill(null), currentTurn = 0) =>
  run(fresh(), { type: 'connected' }, { type: 'started', payload: { roomId: 'r1', players, board, currentTurn, mark: 'X', rulesVersion: RULES_VERSION } });

const count = (s: string, needle: string) => s.split(needle).length - 1;

test('connecting', () => {
  assert.match(html(fresh()), /Connecting…/);
});

test('waiting rooms: queue, host (with the code), join, hosted, left', () => {
  const w = (kind: 'queue' | 'host' | 'join' | 'hosted' | 'left') => html(run(fresh(), { type: 'connected' }, { type: 'resume_failed' }, { type: 'waiting', kind, roomCode: 'ABC123' }));
  assert.match(w('queue'), /Finding an opponent/);
  assert.match(w('queue'), /Leave queue/);
  assert.match(w('host'), /ABC123/);
  assert.match(w('host'), /Copy code/);
  assert.match(w('join'), /Joining room ABC123/);
  assert.match(w('hosted'), /organiser/);
  assert.match(w('left'), /Find a match/);
});

test('joining problems read as plain sentences', () => {
  const base = run(fresh(), { type: 'connected' }, { type: 'resume_failed' }, { type: 'waiting', kind: 'join', roomCode: 'ABC123' });
  assert.match(html(run(base, { type: 'server_error', message: 'x', code: 'ROOM_FULL' })), /already has two players/);
  assert.match(html(run(base, { type: 'server_error', message: 'x', code: 'ROOM_NOT_FOUND' })), /Waiting for the host/);
});

test('my turn: nine labelled cells, all playable, a Resign button', () => {
  const out = html(playing());
  assert.equal(count(out, 'class="ttt-cell"'), 9);
  assert.equal(count(out, 'data-playable="true"'), 9);
  assert.match(out, /aria-label="Row 1, column 1, empty"/);
  assert.match(out, /Your turn/);
  assert.match(out, /Resign/);
});

test("opponent's turn: nothing is playable and it says so", () => {
  const out = html(playing([X, _, _, _, _, _, _, _, _], 1));
  assert.equal(count(out, 'data-playable="true"'), 0);
  assert.match(out, /Bob is thinking/);
  assert.match(out, /aria-label="Row 1, column 1, X"/);
  assert.match(out, /aria-disabled="true"/);
});

test('a move in flight shows as sending and is not playable again', () => {
  const out = html(run(playing(), { type: 'move_request', cell: 4 }));
  assert.match(out, /Sending your move/);
  assert.equal(count(out, 'data-playable="true"'), 0);
  assert.match(out, /data-pending="true"/);
});

test('a line on the board is struck through before the server announces the result', () => {
  const out = html(playing([X, X, X, O, O, _, _, _, _], 1));
  assert.equal(count(out, 'class="ttt-strike"'), 1);
  assert.equal(count(out, 'data-win="true"'), 3);
});

test('game over: result card with the reason, no resign button, no playable cells', () => {
  const out = html(run(playing([X, X, X, O, O, _, _, _, _], 1), { type: 'game_over', payload: { winner: 'me', reason: 'victory', winningLine: [0, 1, 2] } }));
  assert.match(out, /You won!/);
  assert.match(out, /You got three in a row\./);
  assert.doesNotMatch(out, /Resign/);
  assert.equal(count(out, 'data-playable="true"'), 0);
  const draw = html(run(playing([X, O, X, X, O, O, O, X, X], 1), { type: 'game_over', payload: { reason: 'draw' } }));
  assert.match(draw, /It’s a draw/);
  assert.equal(count(draw, 'class="ttt-strike"'), 0);
});

test('banners: offline, opponent offline, AFK, notice, newer server rules', () => {
  assert.match(html(run(playing(), { type: 'disconnected' })), /Connection lost/);
  assert.match(html(run(playing(), { type: 'peer_offline', playerId: 'them' })), /Your opponent disconnected/);
  assert.match(html(run(playing(), { type: 'afk_warning', at: Date.now(), payload: { playerId: 'me', secondsRemaining: 30, expiresAt: Date.now() + 30_000 } })), /or you forfeit/);
  assert.match(html(run(playing(), { type: 'notice', message: 'Invalid move' })), /Invalid move/);
  const newer = run(fresh(), { type: 'connected' }, { type: 'started', payload: { roomId: 'r', players, board: new Array(9).fill(null), currentTurn: 0, mark: 'X', rulesVersion: '9.0.0' } });
  assert.match(html(newer), /newer rules/);
});

test('spectator view: watching, no resign', () => {
  const s = run(initialClientState({ playerId: 'spectator_1', role: 'spectator' }), { type: 'connected' },
    { type: 'spectating', payload: { roomId: 'r1', players, board: [X, _, _, _, O, _, _, _, _], currentTurn: 0, spectatorCount: 3 } });
  const out = html(s);
  assert.match(out, /Watching with 3 viewers/);
  assert.doesNotMatch(out, /Resign/);
  assert.equal(count(out, 'data-playable="true"'), 0);
});

test('fatal states explain themselves', () => {
  const expired = reduce(fresh(), { type: 'connect_error', code: 'TOKEN_EXPIRED', message: 'unauthorized' });
  assert.match(html(expired), /link has expired/);
});

test('board: user text cannot reach the markup (names are escaped)', () => {
  const evil = run(fresh(), { type: 'connected' }, { type: 'started', payload: { roomId: 'r', players: [{ id: 'me', username: '<img src=x onerror=alert(1)>' }, players[1]], board: new Array(9).fill(null), currentTurn: 0, mark: 'X', rulesVersion: RULES_VERSION } });
  const out = html(evil);
  assert.doesNotMatch(out, /<img/);
  assert.match(out, /&lt;img/);
});

test('Board on its own: ghost mark only on playable cells', () => {
  const out = renderToStaticMarkup(createElement(Board, { cells: [X, _, _, _, _, _, _, _, _], playable: [1, 2], winningLine: null, ghost: O, onPlay: noop }));
  assert.equal(count(out, 'class="ttt-ghost"'), 2);
});

test('practice page: opponent options, nine playable cells, New game', () => {
  const out = renderToStaticMarkup(createElement(Practice)).replace(/<style>[\s\S]*?<\/style>/, '');
  assert.match(out, /Practice/);
  assert.match(out, /Unbeatable/);
  assert.equal(count(out, 'data-playable="true"'), 9);
  assert.match(out, /New game/);
});
