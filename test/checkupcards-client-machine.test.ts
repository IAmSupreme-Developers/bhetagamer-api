import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHKOBE_RULES, RULES_VERSION } from '@beta-gamer/chkobe';
import type { Card, ChkobeTable, Rank, Suit } from '@beta-gamer/chkobe';
import {
  Action, ClientState, attemptDraw, attemptPlay, canDraw, cardName, cardShort, checkApplies, compareRules, drawLabel, feedText,
  initialClientState, isMyTurn, needsSuit, opponentsInOrder, parseHand, parseTable, playableCardIds, reasonText, reduce, verdictFor,
} from '../src/app/games/checkupcards/_lib/machine';

// ── Builders ─────────────────────────────────────────────────────────────────────────────────────

const card = (rank: Rank, suit: Suit): Card => ({ id: `${rank}_${suit}`, rank, suit, isJoker: false });
const JOKER: Card = { id: 'JOKER_red', rank: 'JOKER', suit: 'red', isJoker: true };
const players = [{ id: 'me', username: 'Ada' }, { id: 'them', username: 'Bob' }];

function table(patch: Partial<ChkobeTable> = {}, top: Card = card('5', 'hearts'), counts: number[] = [3, 3]): ChkobeTable {
  return {
    discardPile: [card('9', 'clubs'), top],
    deckCount: 30,
    currentTurn: 0,
    activeSuit: null,
    pendingPickup: null,
    finishedPlayers: [],
    gameOver: false,
    winners: [],
    players: counts.map((handCount, i) => ({ id: i === 0 ? 'me' : i === 1 ? 'them' : `p${i + 1}`, handCount, declaredCheck: false })),
    ...patch,
  };
}

const run = (s: ClientState, ...a: Action[]) => a.reduce(reduce, s);
const fresh = () => initialClientState({ playerId: 'me', role: 'player', roomCode: 'ABC123' });
const HAND = [card('K', 'hearts'), card('2', 'clubs'), card('5', 'spades')];

function playing(hand: Card[] = HAND, t: ChkobeTable = table(), extra: Partial<Parameters<typeof startedPayload>[2]> = {}) {
  return run(fresh(), { type: 'connected' }, { type: 'started', payload: startedPayload(hand, t, extra) });
}
function startedPayload(hand: Card[], t: ChkobeTable, extra: { rulesVersion?: string; rules?: unknown; players?: typeof players } = {}) {
  return { roomId: 'r1', players: extra.players ?? players, hand, publicState: t, rules: extra.rules ?? CHKOBE_RULES, rulesVersion: extra.rulesVersion ?? RULES_VERSION };
}
const ids = (cards: Card[]) => cards.map((c) => c.id);

// ── A match begins ───────────────────────────────────────────────────────────────────────────────

test('a started match: my hand, the table, my turn, and only the cards that fit are playable', () => {
  const s = playing();
  assert.equal(s.phase, 'playing');
  assert.deepEqual(ids(s.shownHand), ['K_hearts', '2_clubs', '5_spades']);
  assert.equal(s.prediction, true);
  assert.equal(isMyTurn(s), true);
  assert.deepEqual(playableCardIds(s), ['K_hearts', '5_spades'], 'K♥ matches the suit, 5♠ the rank; 2♣ matches nothing');
  assert.equal(s.fatal, null);
});

test('the table never carries anybody\'s cards, even when the server sends a hand on a player', () => {
  const dirty = { ...table(), players: [{ id: 'me', handCount: 3, declaredCheck: false, hand: HAND }, { id: 'them', handCount: 3, declaredCheck: false }] };
  const parsed = parseTable(dirty)!;
  for (const p of parsed.players) assert.equal('hand' in p, false);
  assert.equal(parseTable({ nonsense: true }), null);
  assert.equal(parseHand([{ id: 'x' }]), null);
  assert.equal(parseHand('nope'), null);
});

test('a started match whose table cannot be read closes with a plain message', () => {
  const s = run(fresh(), { type: 'connected' }, { type: 'started', payload: { roomId: 'r1', players, hand: [], publicState: { broken: true } } });
  assert.equal(s.phase, 'closed');
  assert.match(s.fatal!.message, /cannot read/);
});

// ── Playing a card ───────────────────────────────────────────────────────────────────────────────

test('optimistic play: the card is on the table and out of my hand at once, sent once, blocked while in flight', () => {
  const s0 = playing();
  const { state: s1, send } = attemptPlay(s0, 'K_hearts');
  assert.deepEqual(send, { cardId: 'K_hearts' });
  assert.equal(s1.shown!.discardPile.at(-1)!.id, 'K_hearts');
  assert.deepEqual(ids(s1.shownHand), ['2_clubs', '5_spades']);
  assert.equal(s1.confirmed!.discardPile.at(-1)!.id, '5_hearts', 'what the server confirmed has not moved');
  assert.deepEqual(s1.pending, { kind: 'play', cardId: 'K_hearts', optimistic: true, missedCheck: false });
  assert.equal(s1.shown!.currentTurn, 1, 'it already shows as their turn');
  // a second click while the first is unanswered goes nowhere
  const again = attemptPlay(s1, '5_spades');
  assert.equal(again.send, null);
  assert.equal(again.state, s1);
  assert.deepEqual(playableCardIds(s1), []);
});

test('the server confirming the play, then sending my new hand, settles everything', () => {
  const s1 = attemptPlay(playing(), 'K_hearts').state;
  const serverTable = table({ currentTurn: 1 }, card('K', 'hearts'), [2, 3]);
  const s2 = run(s1, { type: 'move', playerId: 'me', cardId: 'K_hearts', publicState: serverTable }, { type: 'hand', hand: [card('2', 'clubs'), card('5', 'spades')] });
  assert.equal(s2.pending, null);
  assert.equal(s2.notice, null);
  assert.deepEqual(s2.confirmed, s2.shown);
  assert.equal(s2.confirmed!.currentTurn, 1);
  assert.deepEqual(ids(s2.shownHand), ['2_clubs', '5_spades']);
  assert.equal(s2.lastPlay?.card.id, 'K_hearts');
  assert.equal(feedText(s2, s2.feed.at(-1)!), 'You played K♥');
});

test('the opponent plays, and it is my turn again', () => {
  const s = run(playing(), { type: 'move', playerId: 'me', cardId: 'K_hearts', publicState: table({ currentTurn: 1 }, card('K', 'hearts'), [2, 3]) });
  const s2 = run(s, { type: 'hand', hand: [card('2', 'clubs'), card('5', 'spades')] },
    { type: 'move', playerId: 'them', cardId: '7_hearts', publicState: table({ currentTurn: 0, pendingPickup: { total: 2, targetPlayerIndex: 0 } }, card('7', 'hearts'), [2, 2]) });
  assert.equal(isMyTurn(s2), true);
  assert.equal(feedText(s2, s2.feed.at(-1)!), 'Bob played 7♥');
  assert.equal(s2.lastPlay?.playerId, 'them');
});

test('a server error rolls the optimistic play back and shows the message', () => {
  const s1 = attemptPlay(playing(), 'K_hearts').state;
  const s2 = reduce(s1, { type: 'server_error', message: 'Invalid card' });
  assert.equal(s2.pending, null);
  assert.deepEqual(s2.shown, s2.confirmed);
  assert.deepEqual(ids(s2.shownHand), ['K_hearts', '2_clubs', '5_spades']);
  assert.equal(s2.notice, 'Invalid card');
});

test('no answer in time rolls the play back; a late answer still wins', () => {
  const s1 = attemptPlay(playing(), 'K_hearts').state;
  const s2 = reduce(s1, { type: 'play_timeout' });
  assert.equal(s2.pending, null);
  assert.deepEqual(ids(s2.shownHand), ['K_hearts', '2_clubs', '5_spades']);
  assert.match(s2.notice!, /did not answer/);
  const s3 = run(s2, { type: 'move', playerId: 'me', cardId: 'K_hearts', publicState: table({ currentTurn: 1 }, card('K', 'hearts'), [2, 3]) }, { type: 'hand', hand: [card('2', 'clubs'), card('5', 'spades')] });
  assert.equal(s3.shown!.discardPile.at(-1)!.id, 'K_hearts');
  assert.deepEqual(ids(s3.shownHand), ['2_clubs', '5_spades']);
});

test('going offline with a play in flight drops it', () => {
  const s = reduce(attemptPlay(playing(), 'K_hearts').state, { type: 'disconnected' });
  assert.equal(s.pending, null);
  assert.equal(s.connected, false);
  assert.deepEqual(ids(s.shownHand), ['K_hearts', '2_clubs', '5_spades']);
  assert.deepEqual(playableCardIds(s), []);
});

test('plays the shared rules refuse are never sent: wrong card, not in hand, not my turn, offline', () => {
  const s = playing();
  const wrong = attemptPlay(s, '2_clubs');
  assert.equal(wrong.send, null);
  assert.match(wrong.state.notice!, /cannot be played now/);
  assert.match(attemptPlay(s, 'Q_spades').state.notice!, /not in your hand/);
  const theirTurn = playing(HAND, table({ currentTurn: 1 }));
  assert.match(attemptPlay(theirTurn, 'K_hearts').state.notice!, /Wait for your turn/);
  assert.match(attemptPlay(reduce(s, { type: 'disconnected' }), 'K_hearts').state.notice!, /offline/);
});

// ── A J asks for a suit ──────────────────────────────────────────────────────────────────────────

test('a J must name a suit first; with one, it is drawn and sent with it', () => {
  const s = playing([card('J', 'clubs'), card('2', 'clubs')]);
  assert.equal(needsSuit(s, card('J', 'clubs')), true);
  assert.equal(needsSuit(s, card('K', 'hearts')), false);
  const refused = attemptPlay(s, 'J_clubs');
  assert.equal(refused.send, null);
  assert.match(refused.state.notice!, /Choose a suit/);
  const ok = attemptPlay(s, 'J_clubs', 'spades');
  assert.deepEqual(ok.send, { cardId: 'J_clubs', declaredSuit: 'spades' });
  assert.equal(ok.state.shown!.activeSuit, 'spades');
});

// ── Check ────────────────────────────────────────────────────────────────────────────────────────

test('Check: it applies when a play would leave one card, the button toggles, and the play carries it', () => {
  const s = playing([card('K', 'hearts'), card('2', 'hearts')], table({}, card('5', 'hearts'), [2, 3]));
  assert.equal(checkApplies(s), true);
  assert.equal(checkApplies(playing()), false, 'three cards: not yet');
  const on = reduce(s, { type: 'toggle_check' });
  assert.equal(on.wantsCheck, true);
  const { send, state } = attemptPlay(on, 'K_hearts');
  assert.deepEqual(send, { cardId: 'K_hearts', declareCheck: true });
  assert.equal(state.wantsCheck, false, 'the toggle resets once it has been used');
  assert.equal(state.pending && state.pending.kind === 'play' && state.pending.missedCheck, false);
});

test('forgetting Check: the client knows a penalty card is coming, until the server charges it', () => {
  const s = playing([card('K', 'hearts'), card('2', 'hearts')], table({}, card('5', 'hearts'), [2, 3]));
  const sent = attemptPlay(s, 'K_hearts');
  assert.deepEqual(sent.send, { cardId: 'K_hearts' });
  assert.equal(sent.state.pending && sent.state.pending.kind === 'play' && sent.state.pending.missedCheck, true);
  const confirmed = reduce(sent.state, { type: 'move', playerId: 'me', cardId: 'K_hearts', publicState: table({ currentTurn: 1 }, card('K', 'hearts'), [1, 3]) });
  assert.equal(confirmed.owesPenalty, true);
  const charged = reduce(confirmed, { type: 'check_penalty', playerId: 'me' });
  assert.equal(charged.owesPenalty, false);
  assert.equal(feedText(charged, charged.feed.at(-1)!), 'You drew a penalty card');
});

test('Check is toggled only when it applies and nothing is in flight', () => {
  assert.equal(reduce(playing(), { type: 'toggle_check' }).wantsCheck, false);
});

// ── Drawing ──────────────────────────────────────────────────────────────────────────────────────

test('drawing is never predicted: nothing changes on screen until the server says what came', () => {
  const s = playing();
  assert.equal(canDraw(s), true);
  assert.equal(drawLabel(s), 'Draw a card');
  const { state, send } = attemptDraw(s);
  assert.equal(send, true);
  assert.deepEqual(state.shown, s.shown);
  assert.deepEqual(ids(state.shownHand), ids(s.shownHand));
  assert.deepEqual(state.pending, { kind: 'draw' });
  assert.equal(canDraw(state), false, 'one thing in flight at a time');
  const done = run(state,
    { type: 'drew', playerId: 'me', count: 1, publicState: table({ currentTurn: 1 }, card('5', 'hearts'), [4, 3]) },
    { type: 'hand', hand: [...HAND, card('Q', 'spades')] });
  assert.equal(done.pending, null);
  assert.equal(done.shownHand.length, 4);
  assert.equal(feedText(done, done.feed.at(-1)!), 'You drew a card');
});

test('with a pickup owed to me the button says so and drawing absorbs it', () => {
  const owed = table({ pendingPickup: { total: 2, targetPlayerIndex: 0 } }, card('7', 'hearts'));
  const s = playing(HAND, owed);
  assert.equal(drawLabel(s), 'Pick up 2');
  assert.deepEqual(playableCardIds(s), [], 'nothing normal can be played on a pickup');
  const done = run(attemptDraw(s).state, { type: 'drew', playerId: 'me', count: 2, publicState: table({ currentTurn: 1 }, card('7', 'hearts'), [5, 3]) });
  assert.equal(feedText(done, done.feed.at(-1)!), 'You picked up 2');
});

test('a draw error or silence clears "in flight" without touching the cards', () => {
  const s = attemptDraw(playing()).state;
  const e = reduce(s, { type: 'server_error', message: 'Not your turn' });
  assert.equal(e.pending, null);
  assert.equal(e.notice, 'Not your turn');
  const t = reduce(s, { type: 'play_timeout' });
  assert.equal(t.pending, null);
  assert.equal(attemptDraw(playing(HAND, table({ currentTurn: 1 }))).send, false);
});

// ── Rules versions ───────────────────────────────────────────────────────────────────────────────

test('a server on a newer rules major: no prediction, every card is offered, the play is forwarded and nothing is drawn early', () => {
  assert.equal(compareRules('1.0.0'), 'server_newer');
  assert.equal(compareRules(undefined), 'unknown');
  assert.equal(compareRules(RULES_VERSION), 'same');
  const s = playing(HAND, table(), { rulesVersion: '9.0.0' });
  assert.equal(s.prediction, false);
  assert.equal(s.versions, 'server_newer');
  assert.deepEqual(playableCardIds(s), ['K_hearts', '2_clubs', '5_spades']);
  const { state, send } = attemptPlay(s, '2_clubs');
  assert.deepEqual(send, { cardId: '2_clubs' });
  assert.deepEqual(state.shown, s.shown, 'nothing drawn before the server answers');
  assert.deepEqual(ids(state.shownHand), ids(s.shownHand));
});

test('the rules the server announces are the rules used', () => {
  const rankOnly = { ...CHKOBE_RULES, matchRules: { canMatchByRank: true, canMatchBySuit: false } };
  const s = playing(HAND, table(), { rules: rankOnly });
  assert.deepEqual(playableCardIds(s), ['5_spades'], 'with rank-only matching the K♥ no longer fits the 5♥');
});

// ── Game over ────────────────────────────────────────────────────────────────────────────────────

test('game over: the verdict comes from the winners, and the reason reads as a sentence', () => {
  const won = reduce(playing(), { type: 'game_over', payload: { winner: 'me', winners: ['me'], reason: 'victory' } });
  assert.equal(won.phase, 'over');
  assert.equal(verdictFor(won), 'win');
  assert.equal(reasonText(won), 'You played your last card.');
  const lost = reduce(playing(), { type: 'game_over', payload: { winner: 'them', winners: ['them'], reason: 'victory' } });
  assert.equal(verdictFor(lost), 'lose');
  assert.equal(reasonText(lost), 'Bob played their last card.');
  const timedOut = reduce(playing(), { type: 'game_over', payload: { winner: 'me', winners: [], reason: 'afk_timeout' } });
  assert.equal(verdictFor(timedOut), 'win', 'the survivor is the winner even when the winners list is empty');
  assert.equal(reasonText(timedOut), 'Your opponent ran out of time.');
  assert.equal(reasonText(reduce(playing(), { type: 'game_over', payload: { winner: 'them', winners: ['them'], reason: 'disconnect' } })), 'You were disconnected for too long.');
  assert.equal(reasonText(reduce(playing(), { type: 'game_over', payload: { winner: 'me', winners: ['me'], reason: 'resignation' } })), 'Your opponent resigned.');
  assert.equal(verdictFor(reduce(playing(), { type: 'game_over', payload: { reason: 'weird' } })), 'ended');
});

test('a team win counts for every member', () => {
  const four = [...players, { id: 'p3', username: 'Cy' }, { id: 'p4', username: 'Di' }];
  const s = playing(HAND, table({}, card('5', 'hearts'), [3, 3, 3, 3]), { players: four });
  const done = reduce(s, { type: 'game_over', payload: { winner: 'me', winners: ['me', 'p3'], reason: 'victory' } });
  assert.equal(verdictFor(done), 'win');
  assert.equal(reasonText(done), 'Your team played its last card.');
});

test('a spectator gets neutral wording and cannot play', () => {
  const spec = initialClientState({ playerId: 'spectator_1', role: 'spectator' });
  const s = run(spec, { type: 'connected' }, { type: 'spectating', payload: { roomId: 'r1', players, publicState: table(), spectatorCount: 2 } });
  assert.equal(s.phase, 'playing');
  assert.deepEqual(s.shownHand, []);
  assert.equal(s.spectators, 2);
  assert.equal(attemptPlay(s, 'K_hearts').send, null);
  assert.equal(attemptDraw(s).send, false);
  const done = reduce(s, { type: 'game_over', payload: { winner: 'them', winners: ['them'], reason: 'victory' } });
  assert.equal(verdictFor(done), 'ended');
  assert.deepEqual(opponentsInOrder(s), ['me', 'them'], 'a viewer sees everyone, in seat order');
});

// ── Everything around the match ──────────────────────────────────────────────────────────────────

test('opponents are listed clockwise starting after me', () => {
  const four = [...players, { id: 'p3', username: 'Cy' }, { id: 'p4', username: 'Di' }];
  const s = playing(HAND, table({}, card('5', 'hearts'), [3, 3, 3, 3]), { players: four });
  assert.deepEqual(opponentsInOrder(s), ['them', 'p3', 'p4']);
});

test('AFK warning: the deadline is the server\'s clock, or the relative seconds when this clock is far off; any play clears it', () => {
  const s = playing();
  const near = reduce(s, { type: 'afk_warning', payload: { playerId: 'me', secondsRemaining: 30, expiresAt: 31_000 }, at: 1000 });
  assert.equal(near.afk?.deadline, 31_000);
  const skewed = reduce(s, { type: 'afk_warning', payload: { playerId: 'me', secondsRemaining: 30, expiresAt: 5_000_000 }, at: 1000 });
  assert.equal(skewed.afk?.deadline, 31_000);
  const cleared = reduce(near, { type: 'move', playerId: 'them', cardId: '7_hearts', publicState: table({ currentTurn: 0 }, card('7', 'hearts')) });
  assert.equal(cleared.afk, null, 'this game never sends an "afk cleared" event, so the next play or draw clears it');
  assert.equal(reduce(near, { type: 'drew', playerId: 'them', count: 1, publicState: table() }).afk, null);
});

test('opponent offline / online, with no duplicates', () => {
  let s = playing();
  s = run(s, { type: 'peer_offline', playerId: 'them' }, { type: 'peer_offline', playerId: 'them' });
  assert.deepEqual(s.offlinePlayers, ['them']);
  assert.deepEqual(reduce(s, { type: 'peer_online', playerId: 'them' }).offlinePlayers, []);
});

test('a player who runs out of time and leaves: the table follows the server and the feed says so', () => {
  const three = [...players, { id: 'p3', username: 'Cy' }];
  const s = playing(HAND, table({}, card('5', 'hearts'), [3, 3, 3]), { players: three });
  const after = reduce(s, { type: 'forfeited', playerId: 'p3', publicState: table({}, card('5', 'hearts'), [3, 3]) });
  assert.equal(after.shown!.players.length, 2);
  assert.equal(feedText(after, after.feed.at(-1)!), 'Cy ran out of time and left');
});

test('resume: a seat restored mid-game comes back with the hand and the AFK countdown', () => {
  const s = run(fresh(), { type: 'connected' }, {
    type: 'resumed',
    payload: { roomId: 'r1', players, hand: HAND, publicState: table(), rules: CHKOBE_RULES, rulesVersion: RULES_VERSION, afkWarning: { playerId: 'me', expiresAt: 99_000 } },
  });
  assert.equal(s.phase, 'playing');
  assert.equal(s.resuming, false);
  assert.deepEqual(ids(s.shownHand), ids(HAND));
  assert.equal(s.afk?.deadline, 99_000);
});

test('resume: a host who reloads before the room filled goes back to the waiting room; a fresh visit is not shown an error', () => {
  const host = run(fresh(), { type: 'connected' }, { type: 'resumed', payload: { roomId: 'r1', players } });
  assert.equal(host.phase, 'waiting');
  assert.equal(host.waiting?.kind, 'host');
  assert.equal(host.waiting?.roomCode, 'ABC123');
  const visit = run(fresh(), { type: 'connected' }, { type: 'server_error', message: 'Reconnection failed' });
  assert.equal(visit.notice, null);
  assert.equal(visit.phase, 'connecting');
});

test('resume failing in the middle of a match means the match is gone', () => {
  const s = reduce(playing(), { type: 'resume_failed' });
  assert.equal(s.phase, 'closed');
  assert.equal(s.fatal?.code, 'MATCH_OVER');
});

test('refused handshakes: expired and invalid tokens are fatal, network errors are not', () => {
  assert.equal(reduce(fresh(), { type: 'connect_error', code: 'TOKEN_EXPIRED', message: 'x' }).fatal?.code, 'TOKEN_EXPIRED');
  assert.equal(reduce(fresh(), { type: 'connect_error', code: 'TOKEN_INVALID', message: 'x' }).fatal?.code, 'TOKEN_INVALID');
  assert.equal(reduce(fresh(), { type: 'connect_error', message: 'xhr poll error' }).fatal, null);
});

test('waiting rooms: the host sees the code and a count, joiners see the count grow, and joining problems show against the room', () => {
  const host = run(fresh(), { type: 'connected' }, { type: 'resume_failed' }, { type: 'waiting', kind: 'host', roomCode: 'ABC123' }, { type: 'room_created', roomId: 'r9', roomCode: 'ABC123' });
  assert.equal(host.waiting?.playerCount, 1);
  assert.equal(host.waiting?.needed, 4, 'a private room starts at four players');
  assert.equal(reduce(host, { type: 'room_players', count: 3 }).waiting?.playerCount, 3);
  const join = run(fresh(), { type: 'connected' }, { type: 'resume_failed' }, { type: 'waiting', kind: 'join', roomCode: 'ABC123' });
  assert.equal(reduce(join, { type: 'server_error', message: 'x', code: 'ROOM_FULL' }).waiting?.joinProblem, 'full');
  assert.equal(reduce(join, { type: 'server_error', message: 'x', code: 'ROOM_NOT_FOUND' }).waiting?.joinProblem, 'not_found');
  const queue = run(fresh(), { type: 'connected' }, { type: 'waiting', kind: 'queue' });
  assert.equal(reduce(queue, { type: 'room_players', count: 3 }), queue, 'a count means nothing in the queue');
});

test('a new game:started replaces everything from the last match', () => {
  const s0 = reduce(playing(), { type: 'game_over', payload: { winner: 'me', winners: ['me'], reason: 'victory' } });
  const s1 = reduce(s0, { type: 'started', payload: startedPayload([card('A', 'spades')], table()) });
  assert.equal(s1.phase, 'playing');
  assert.equal(s1.outcome, null);
  assert.equal(s1.feed.length, 0);
  assert.deepEqual(ids(s1.shownHand), ['A_spades']);
});

test('cards read as words and symbols', () => {
  assert.equal(cardName(card('7', 'hearts')), '7 of hearts');
  assert.equal(cardName(card('A', 'spades')), 'ace of spades');
  assert.equal(cardName(JOKER), 'red joker');
  assert.equal(cardShort(card('10', 'diamonds')), '10♦');
  assert.equal(cardShort(JOKER), 'Joker');
});

test('state stays plain JSON through a whole exchange, and the reducer never mutates its input', () => {
  const freeze = <T,>(v: T): T => {
    if (v && typeof v === 'object') { Object.freeze(v); for (const x of Object.values(v as Record<string, unknown>)) freeze(x); }
    return v;
  };
  let s = freeze(playing());
  const steps: Action[] = [
    { type: 'play_request', cardId: 'K_hearts' },
    { type: 'move', playerId: 'me', cardId: 'K_hearts', publicState: table({ currentTurn: 1 }, card('K', 'hearts'), [2, 3]) },
    { type: 'hand', hand: [card('2', 'clubs'), card('5', 'spades')] },
    { type: 'check_declared', playerId: 'me' },
    { type: 'afk_warning', payload: { playerId: 'them', secondsRemaining: 20, expiresAt: 20_000 }, at: 0 },
    { type: 'drew', playerId: 'them', count: 1, publicState: table({ currentTurn: 0 }, card('K', 'hearts'), [2, 4]) },
    { type: 'game_over', payload: { winner: 'me', winners: ['me'], reason: 'victory' } },
  ];
  for (const a of steps) {
    s = freeze(reduce(s, a));
    assert.deepEqual(JSON.parse(JSON.stringify(s)), s);
  }
});
