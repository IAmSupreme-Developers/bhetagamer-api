import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CHKOBE_RULES, RULES_VERSION } from '@beta-gamer/chkobe';
import type { Card, ChkobeTable, Rank, Suit } from '@beta-gamer/chkobe';
import { GameView } from '../src/app/games/checkupcards/_components/GameView';
import type { GameActions } from '../src/app/games/checkupcards/_components/GameView';
import { Home } from '../src/app/games/checkupcards/_components/Home';
import { HandCard, PlayingCard } from '../src/app/games/checkupcards/_components/Cards';
import { Action, ClientState, initialClientState, reduce } from '../src/app/games/checkupcards/_lib/machine';

const card = (rank: Rank, suit: Suit): Card => ({ id: `${rank}_${suit}`, rank, suit, isJoker: false });
const JOKER: Card = { id: 'JOKER_red', rank: 'JOKER', suit: 'red', isJoker: true };
const players = [{ id: 'me', username: 'Ada' }, { id: 'them', username: 'Bob' }];
const noop = () => {};
const actions: GameActions = { play: noop, draw: noop, toggleCheck: noop, resign: noop, leaveQueue: noop, findMatch: noop, retryJoin: noop, dismissNotice: noop };

// The inline <style> block mentions attribute selectors (data-playable="true" ...); drop it so counts see only real markup.
const html = (state: ClientState, a: GameActions = actions) => renderToStaticMarkup(createElement(GameView, { state, actions: a })).replace(/<style>[\s\S]*?<\/style>/, '');
const run = (s: ClientState, ...a: Action[]) => a.reduce(reduce, s);
const fresh = () => initialClientState({ playerId: 'me', role: 'player', roomCode: 'ABC123' });
const count = (s: string, needle: string) => s.split(needle).length - 1;

function table(patch: Partial<ChkobeTable> = {}, top: Card = card('5', 'hearts'), counts: number[] = [3, 3]): ChkobeTable {
  return {
    discardPile: [card('9', 'clubs'), top], deckCount: 30, currentTurn: 0, activeSuit: null, pendingPickup: null,
    finishedPlayers: [], gameOver: false, winners: [],
    players: counts.map((handCount, i) => ({ id: i === 0 ? 'me' : i === 1 ? 'them' : `p${i + 1}`, handCount, declaredCheck: false })),
    ...patch,
  };
}
const HAND = [card('K', 'hearts'), card('2', 'clubs'), card('5', 'spades')];
const playing = (hand: Card[] = HAND, t: ChkobeTable = table(), roster = players) =>
  run(fresh(), { type: 'connected' }, { type: 'started', payload: { roomId: 'r1', players: roster, hand, publicState: t, rules: CHKOBE_RULES, rulesVersion: RULES_VERSION } });
const waiting = (kind: 'queue' | 'host' | 'join' | 'hosted' | 'left') =>
  run(fresh(), { type: 'connected' }, { type: 'resume_failed' }, { type: 'waiting', kind, roomCode: 'ABC123' });

test('connecting', () => {
  assert.match(html(fresh()), /Connecting…/);
});

test('waiting rooms: queue, host (with the code and the count), join (with the count), hosted, left', () => {
  assert.match(html(waiting('queue')), /Finding opponents/);
  assert.match(html(waiting('queue')), /Leave queue/);
  const host = html(run(waiting('host'), { type: 'room_created', roomId: 'r9', roomCode: 'ABC123' }, { type: 'room_players', count: 3 }));
  assert.match(host, /ABC123/);
  assert.match(host, /Copy code/);
  assert.match(host, /3 of 4 players have joined/);
  const join = html(run(waiting('join'), { type: 'room_players', count: 2 }));
  assert.match(join, /Joining room ABC123/);
  assert.match(join, /2 of 4 players have joined/);
  assert.match(html(waiting('hosted')), /organiser/);
  assert.match(html(waiting('left')), /Find a match/);
});

test('joining problems read as plain sentences', () => {
  assert.match(html(run(waiting('join'), { type: 'server_error', message: 'x', code: 'ROOM_FULL' })), /already full/);
  assert.match(html(run(waiting('join'), { type: 'server_error', message: 'x', code: 'ROOM_NOT_FOUND' })), /Waiting for the host/);
});

test('my turn: the hand is labelled card by card, the playable ones say so, and there are a Draw and a Resign button', () => {
  const out = html(playing());
  assert.equal(count(out, 'class="cc-hand-card"'), 3);
  assert.equal(count(out, 'data-playable="true"'), 2);
  assert.match(out, /aria-label="king of hearts, playable"/);
  assert.match(out, /aria-label="2 of clubs, not playable now"/);
  assert.match(out, /Your turn/);
  assert.match(out, /Draw a card/);
  assert.match(out, /Resign/);
  assert.match(out, /Your hand · 3/);
});

test('the table: the opponent with their card count, the deck count, the top of the discard pile', () => {
  const out = html(playing());
  assert.match(out, /Bob/);
  assert.match(out, /aria-label="3 cards in hand"/);
  assert.match(out, /Deck · 30/);
  assert.match(out, /aria-label="5 of hearts"/);
});

test("the opponent's turn: nothing is playable, Draw is off, and it says who is thinking", () => {
  const out = html(playing(HAND, table({ currentTurn: 1 })));
  assert.equal(count(out, 'data-playable="true"'), 0);
  assert.match(out, /Bob is thinking…/);
  assert.match(out, /<button type="button" class="cc-btn" disabled="">Draw<\/button>/, 'the draw button is there but off');
});

test('a play in flight is shown at once: the card is on the pile and out of the hand, and it reads as their turn', () => {
  const out = html(run(playing(), { type: 'play_request', cardId: 'K_hearts' }));
  assert.equal(count(out, 'class="cc-hand-card"'), 2);
  assert.match(out, /aria-label="king of hearts"/, 'the K♥ is now the top card');
  assert.match(out, /Bob is thinking…/);
});

test('a pickup owed to me: the chip, the heading, and the button says Pick up', () => {
  const owed = table({ pendingPickup: { total: 2, targetPlayerIndex: 0 } }, card('7', 'hearts'));
  const out = html(playing(HAND, owed));
  assert.match(out, /You owe a pickup of 2/);
  assert.match(out, /Your turn: you owe a pickup of 2/);
  assert.match(out, /Pick up 2/);
  assert.equal(count(out, 'data-playable="true"'), 0);
});

test('a pickup owed by the opponent, and a suit asked for by a J', () => {
  const out = html(playing(HAND, table({ pendingPickup: { total: 4, targetPlayerIndex: 1 }, currentTurn: 1, activeSuit: 'spades' }, JOKER)));
  assert.match(out, /Bob owes a pickup of 4/);
  assert.match(out, /Suit: <span class="cc-chip-suit">♠<\/span> spades/);
});

test('Check: the button appears with two cards left, and the warning says what happens if it is forgotten', () => {
  const two = playing([card('K', 'hearts'), card('2', 'hearts')], table({}, card('5', 'hearts'), [2, 3]));
  const out = html(two);
  assert.match(out, /Call Check!/);
  assert.match(out, /penalty card/);
  assert.match(html(reduce(two, { type: 'toggle_check' })), /Check! called/);
  assert.doesNotMatch(html(playing()), /Call Check!/);
});

test('a player who called Check! shows a badge; one who forgot is warned', () => {
  const t = table({}, card('5', 'hearts'), [3, 1]);
  t.players[1]!.declaredCheck = true;
  assert.match(html(playing(HAND, t)), /<span class="cc-badge">Check!<\/span>/);
  const owes = run(playing([card('K', 'hearts'), card('2', 'hearts')], table({}, card('5', 'hearts'), [2, 3])),
    { type: 'play_request', cardId: 'K_hearts' },
    { type: 'move', playerId: 'me', cardId: 'K_hearts', publicState: table({ currentTurn: 1 }, card('K', 'hearts'), [1, 3]) });
  assert.match(html(owes), /You didn’t call Check!/);
});

test('three or four players: no Resign button (the server cannot handle it safely)', () => {
  const four = [...players, { id: 'p3', username: 'Cy' }, { id: 'p4', username: 'Di' }];
  const out = html(playing(HAND, table({}, card('5', 'hearts'), [3, 3, 3, 3]), four));
  assert.doesNotMatch(out, /Resign/);
  assert.match(out, /Cy/);
  assert.match(out, /Di/);
});

test('the feed names who did what', () => {
  const s = run(playing(), { type: 'move', playerId: 'them', cardId: '7_hearts', publicState: table({ currentTurn: 0 }, card('7', 'hearts')) });
  assert.match(html(s), /Bob played 7♥/);
});

test('banners: offline, opponent offline, AFK, notice, newer server rules', () => {
  const s = playing();
  assert.match(html(reduce(s, { type: 'disconnected' })), /Connection lost/);
  assert.match(html(reduce(s, { type: 'peer_offline', playerId: 'them' })), /A player disconnected/);
  assert.match(html(reduce(s, { type: 'afk_warning', payload: { playerId: 'me', secondsRemaining: 30, expiresAt: Date.now() + 30_000 }, at: Date.now() })), /Play or draw within/);
  const noticed = html(reduce(s, { type: 'notice', message: 'Wait for your turn.' }));
  assert.match(noticed, /Wait for your turn\./);
  assert.match(noticed, /Dismiss message/);
  const newer = run(fresh(), { type: 'connected' }, { type: 'started', payload: { roomId: 'r', players, hand: HAND, publicState: table(), rules: CHKOBE_RULES, rulesVersion: '9.0.0' } });
  assert.match(html(newer), /newer rules/);
});

test('game over: a result card with the reason, my cards, no hand controls', () => {
  const won = html(reduce(playing(), { type: 'game_over', payload: { winner: 'me', winners: ['me'], reason: 'victory' } }));
  assert.match(won, /You won/);
  assert.match(won, /You played your last card\./);
  assert.doesNotMatch(won, /Resign/);
  assert.doesNotMatch(won, /cc-hand-card/);
  const lost = html(reduce(playing(), { type: 'game_over', payload: { winner: 'them', winners: ['them'], reason: 'afk_timeout' } }));
  assert.match(lost, /You lost/);
  assert.match(lost, /You ran out of time/);
  assert.match(won, /This match is finished/);
});

test('game over with a "Play again" action (mock sessions only)', () => {
  const out = html(reduce(playing(), { type: 'game_over', payload: { winner: 'me', winners: ['me'], reason: 'victory' } }), { ...actions, playAgain: noop });
  assert.match(out, /Play again/);
});

test('spectator view: watching, no hand, no draw, no resign, and everyone is listed', () => {
  const spec = run(initialClientState({ playerId: 'spectator_1', role: 'spectator' }), { type: 'connected' },
    { type: 'spectating', payload: { roomId: 'r1', players, publicState: table(), spectatorCount: 2 } });
  const out = html(spec);
  assert.match(out, /Watching with 2 viewers/);
  assert.doesNotMatch(out, /Your hand/);
  assert.doesNotMatch(out, /Draw a card/);
  assert.doesNotMatch(out, /Resign/);
  assert.match(out, /Ada/);
  assert.match(out, /Bob/);
});

test('fatal states explain themselves', () => {
  assert.match(html(reduce(fresh(), { type: 'connect_error', code: 'TOKEN_EXPIRED', message: 'x' })), /expired/);
  assert.match(html(reduce(fresh(), { type: 'connect_error', code: 'TOKEN_INVALID', message: 'x' })), /not valid/);
  assert.match(html(reduce(playing(), { type: 'resume_failed' })), /no longer available/);
});

test('user text cannot reach the markup: names are escaped', () => {
  const evil = [{ id: 'me', username: 'Ada' }, { id: 'them', username: '<img src=x onerror=alert(1)>' }];
  const out = html(playing(HAND, table(), evil));
  assert.doesNotMatch(out, /<img/);
  assert.match(out, /&lt;img/);
});

test('a card on its own: jokers, suits, colours, and screen-reader names', () => {
  const heart = renderToStaticMarkup(createElement(PlayingCard, { card: card('Q', 'hearts') }));
  assert.match(heart, /aria-label="queen of hearts"/);
  assert.match(heart, /data-red="true"/);
  const spade = renderToStaticMarkup(createElement(PlayingCard, { card: card('A', 'spades') }));
  assert.match(spade, /data-red="false"/);
  const joker = renderToStaticMarkup(createElement(PlayingCard, { card: JOKER }));
  assert.match(joker, /aria-label="red joker"/);
  assert.match(joker, /JOKER/);
  const inButton = renderToStaticMarkup(createElement(HandCard, { card: card('7', 'diamonds'), playable: true, onChoose: noop }));
  assert.match(inButton, /aria-label="7 of diamonds, playable"/);
  assert.equal(count(inButton, 'role="img"'), 0, 'the card inside a button is hidden from screen readers (the button says it)');
});

test('the landing page: a hand of cards, Play online, and the way to open a token', () => {
  const out = renderToStaticMarkup(createElement(Home)).replace(/<style>[\s\S]*?<\/style>/, '');
  assert.match(out, /Play online/);
  assert.match(out, /Open with a session token/);
  assert.match(out, /Call Check/);
  assert.equal(count(out, 'class="cc-pcard"'), 5);
});
