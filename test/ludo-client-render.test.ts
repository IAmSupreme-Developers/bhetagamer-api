import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LUDO_RULES, applyMove, applyRoll, initialState, toWire } from '@beta-gamer/ludo';
import { GameView } from '../src/app/games/ludo/_components/GameView';
import type { GameActions } from '../src/app/games/ludo/_components/GameView';
import { Board } from '../src/app/games/ludo/_components/Board';
import { Die } from '../src/app/games/ludo/_components/Die';
import { Practice } from '../src/app/games/ludo/_components/Practice';
import { initialClientState, reduce } from '../src/app/games/ludo/_lib/machine';
import type { Action, ClientState } from '../src/app/games/ludo/_lib/machine';

const noop = () => {};
const actions: GameActions = { roll: noop, move: noop, leaveQueue: noop, findMatch: noop, retryJoin: noop, dismissNotice: noop };
const PLAYERS = [{ id: 'p0', username: 'Ann' }, { id: 'p1', username: 'Bob' }];

// The inline <style> block mentions selectors (data-movable="true" ...); drop it so counts see only real markup.
const html = (state: ClientState, now = 0) => renderToStaticMarkup(createElement(GameView, { state, actions, now })).replace(/<style>[\s\S]*?<\/style>/, '');
const run = (s: ClientState, ...a: Action[]) => a.reduce(reduce, s);
const fresh = (id = 'p0', role: 'player' | 'spectator' = 'player') => initialClientState({ playerId: id, role, roomCode: 'ABC123' });
const count = (s: string, needle: string) => s.split(needle).length - 1;

function playing(setup: (s: ReturnType<typeof initialState>) => void = () => {}, me = 'p0', role: 'player' | 'spectator' = 'player', names = PLAYERS): ClientState {
  const st = initialState(['p0', 'p1']);
  setup(st);
  return run(fresh(me, role), { type: 'connected' }, { type: 'started', payload: { roomId: 'r1', players: names, color: 'red', state: toWire(st), rules: LUDO_RULES } });
}

test('connecting, then waiting rooms', () => {
  assert.match(html(fresh()), /Connecting…/);
  const w = (kind: 'queue' | 'host' | 'join' | 'hosted' | 'left') => html(run(fresh(), { type: 'connected' }, { type: 'resume_failed' }, { type: 'waiting', kind, roomCode: 'ABC123' }));
  assert.match(w('queue'), /Looking for players/);
  assert.match(w('queue'), /Leave the queue/);
  assert.match(w('host'), /ABC123/);
  assert.match(w('hosted'), /organiser/);
  assert.match(w('left'), /Find a match/);
});

test('fatal states explain themselves', () => {
  const s = run(fresh(), { type: 'connect_error', code: 'TOKEN_EXPIRED', message: 'x' });
  const h = html(s);
  assert.match(h, /expired/);
  assert.match(h, /role="alert"/);
});

test('the board: 16 tokens, 8 safe stars, 72 track cells, one corner area per colour', () => {
  const h = renderToStaticMarkup(createElement(Board, { state: initialState(['a', 'b', 'c', 'd']), rules: LUDO_RULES })).replace(/<style>[\s\S]*?<\/style>/, '');
  for (const c of ['red', 'blue', 'yellow', 'green']) for (let i = 1; i <= 4; i++) assert.match(h, new RegExp(`aria-label="${c} token ${i}"`));
  assert.equal(count(h, '★'), 8);
  assert.equal(count(h, 'stroke="var(--line)"'), 72);
  assert.equal(count(h, 'role="button"'), 0, 'nothing is clickable until a die is pending');
});

test('my turn, nothing rolled: Roll is enabled, no token is clickable', () => {
  const h = html(playing());
  assert.match(h, /Your turn: roll the die\./);
  assert.equal(count(h, 'role="button"'), 0);
  assert.doesNotMatch(h, /<button[^>]*data-variant="primary"[^>]*disabled/);
  assert.match(h, /Ann \(you\)/);
});

test('after a roll with one movable token: exactly that token is a button, Roll is disabled, the die is shown', () => {
  const h = html(playing((s) => { s.players[0].tokens[0].position = 5; s.dice = 2; s.rolled = true; }));
  assert.equal(count(h, 'role="button"'), 1);
  assert.match(h, /aria-label="Move red token 1"/);
  assert.match(h, /You rolled a 2\. Tap the highlighted token\./);
  assert.match(h, /aria-label="Die showing 2"/);
  assert.match(h, /<button[^>]*disabled/);
  assert.equal(count(h, 'class="ludo-ring"'), 1);
});

test('several movable tokens are all clickable, and the status asks you to pick', () => {
  const h = html(playing((s) => { s.players[0].tokens[0].position = 5; s.players[0].tokens[1].position = 9; s.dice = 2; s.rolled = true; }));
  assert.equal(count(h, 'role="button"'), 2);
  assert.match(h, /Pick a token to move/);
});

test('a move in flight: drawn on the new square, ringed, nothing else clickable, and the page says it is waiting', () => {
  const s = run(playing((st) => { st.players[0].tokens[0].position = 5; st.dice = 2; st.rolled = true; }), { type: 'move_request', tokenId: 'red_0' });
  const h = html(s);
  assert.match(h, /Waiting for the server…/);
  assert.equal(count(h, 'role="button"'), 0);
  assert.equal(count(h, 'class="ludo-ring"'), 1);
});

test("the opponent's turn: no buttons, their name is the headline", () => {
  const h = html(playing((s) => { s.currentTurn = 1; }));
  assert.match(h, /Bob is playing…/);
  assert.equal(count(h, 'role="button"'), 0);
});

test('a spectator sees the board but has no Roll button and no clickable token', () => {
  const h = html(playing((s) => { s.players[0].tokens[0].position = 5; s.dice = 2; s.rolled = true; }, 'viewer', 'spectator'));
  assert.equal(count(h, 'role="button"'), 0);
  assert.doesNotMatch(h, />Roll</);
  assert.match(h, /Ann rolled a 2 and is choosing/);
});

test('banners: a notice you can dismiss, offline, a lost connection, and the AFK countdown from the server clock', () => {
  const base = playing();
  assert.match(html(reduce(base, { type: 'notice', message: 'That token cannot move 3.' })), /That token cannot move 3\./);
  assert.match(html(reduce(base, { type: 'notice', message: 'x' })), /Dismiss/);
  assert.match(html(reduce(base, { type: 'disconnected' })), /Connection lost/);
  const afk = reduce(base, { type: 'afk_warning', payload: { playerId: 'p0', secondsRemaining: 4, expiresAt: 1 }, at: 10_000 });
  assert.match(html(afk, 10_000), /Your move: 4s left/);
  assert.match(html(afk, 13_500), /Your move: 1s left/);
  assert.match(html(afk, 99_000), /Your move: 0s left/);
  const other = reduce(base, { type: 'afk_warning', payload: { playerId: 'p1', secondsRemaining: 9, expiresAt: 1 }, at: 0 });
  assert.match(html(other, 0), /Bob has 9s left/);
  assert.match(html(reduce(base, { type: 'peer_offline', playerId: 'p1' })), /offline/);
});

test('game over: the result card with the finishing order', () => {
  const s = run(playing((st) => { st.players[0].rank = 1; st.players[1].rank = 2; st.gameOver = true; st.winners = ['p0', 'p1']; }), { type: 'game_over', payload: { winner: 'p0', winners: ['p0', 'p1'], reason: 'game_over' } });
  const h = html(s);
  assert.match(h, /You won!/);
  assert.match(h, /Order of finishing: Ann, Bob/);
  assert.match(h, /#1/);
  assert.doesNotMatch(h, />Roll</);
});

test('the rules check panel: agreement counts, and a mismatch is loud and opens the panel', () => {
  const ok = html(playing());
  assert.match(ok, /Rules check: package vs server/);
  assert.match(ok, /1 agree/);
  assert.doesNotMatch(ok, /<details[^>]*open/);
  const st = initialState(['p0', 'p1']); st.players[0].tokens[0].position = 5; st.dice = 2; st.rolled = true;
  const bad = toWire(st); bad.movableTokens = ['red_0', 'red_1'];
  const h = html(run(fresh(), { type: 'started', payload: { roomId: 'r', players: PLAYERS, color: 'red', state: bad, rules: LUDO_RULES } }));
  assert.match(h, /1 mismatch/);
  assert.match(h, /legal moves differ/);
  assert.match(h, /<details[^>]*open/);
});

test('rules newer on the server: a banner, and the check panel says local checks are off', () => {
  const st = toWire(initialState(['p0', 'p1']));
  const s = run(fresh(), { type: 'started', payload: { roomId: 'r', players: PLAYERS, color: 'red', state: st, rules: LUDO_RULES, rulesVersion: '99.0.0' } });
  const h = html(s);
  assert.match(h, /newer rules/);
  assert.match(h, /off \(server rules are newer\)/);
});

test('player names are escaped: user text cannot reach the markup', () => {
  const h = html(playing(() => {}, 'p0', 'player', [{ id: 'p0', username: '<img src=x onerror=alert(1)>' }, { id: 'p1', username: 'Bob "</b>"' }]));
  assert.doesNotMatch(h, /<img src=x/);
  assert.match(h, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(h, /<\/b>/);
});

test('the die: the right number of pips, and an empty die before the first roll', () => {
  for (let v = 1; v <= 6; v++) assert.equal(count(renderToStaticMarkup(createElement(Die, { value: v })), '<circle'), v);
  assert.equal(count(renderToStaticMarkup(createElement(Die, { value: null })), '<circle'), 0);
  assert.match(renderToStaticMarkup(createElement(Die, { value: null })), /not rolled yet/);
});

test('practice: before starting it offers 2, 3 or 4 players and a Start button', () => {
  const h = renderToStaticMarkup(createElement(Practice));
  assert.match(h, /Start practice/);
  assert.equal(count(h, '<option'), 3);
});

test('the move that the page predicts is exactly what the package computes (sanity against the board text)', () => {
  const before = initialState(['p0', 'p1']); before.players[0].tokens[0].position = 5; before.players[1].tokens[0].position = 9;
  const r = applyRoll(before, { playerId: 'p0', dice: 4 }) as any;
  const m = applyMove(r.state, { playerId: 'p0', tokenId: 'red_0' }) as any;
  const s = run(fresh(), { type: 'started', payload: { roomId: 'r', players: PLAYERS, color: 'red', state: toWire(m.state, { events: m.events }), rules: LUDO_RULES } });
  assert.match(html(s), /Ann captured Bob's token!/.source.replace("'", '&#x27;').replace(/\\/g, '\\') === '' ? /x/ : /Ann captured Bob&#x27;s token!/);
});

test('a game ended by a timeout (the screenshot case): the page says why, and never claims a win by finishing', () => {
  const base = playing();
  const afk = (me: string) => run({ ...base, playerId: me }, { type: 'game_over', payload: { winner: 'p1', winners: [], reason: 'afk_timeout' } });
  const winner = html(afk('p1'));
  assert.match(winner, /You won: the other player ran out of time\./);
  assert.doesNotMatch(winner, /All four tokens are home/);
  assert.doesNotMatch(winner, /Order of finishing: none/);
  assert.match(winner, /Ended by the server: afk timeout/);
  assert.match(winner, /Game ended because<\/dt><dd>afk_timeout/);
  const loser = html(afk('p0'));
  assert.match(loser, /You lost: you did not move in time\./);
  assert.doesNotMatch(loser, /Order of finishing: none/);
});
