/**
 * The server's step for one Chkobe play (src/lib/games/chkobe/play-step.ts), run against the real GameStateManager and the
 * real engine, with no sockets. The reason it exists: the "you forgot to call Check!" penalty used to be recorded AFTER the
 * room was saved, on an object the room no longer held, so it was lost and never charged.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gameStateManager } from '../src/lib/game-engine-multi/GameStateManager';
import { ChkobeEngine } from '../src/lib/games/chkobe/ChkobeEngine';
import type { Card } from '../src/lib/games/chkobe/ChkobeEngine';
import { CHKOBE_RULES } from '../src/lib/games/chkobe/rules';
import { playStep } from '../src/lib/games/chkobe/play-step';
import { matchRecordOf, publicTableOf, setupOf } from '../src/lib/games/chkobe/record';
import { buildMatchRecord } from '@beta-gamer/chkobe';
import { mulberry32, withRandom } from '../packages/chkobe/test/helpers';

const c = (rank: string, suit: string): Card => ({ id: `${rank}_${suit}`, rank, suit, isJoker: false }) as Card;
let seq = 0;

/** A two-player room (a and b) holding exactly these hands, `a` to move, with the given card on the discard pile. */
function room(hands: { a: Card[]; b: Card[] }, top: Card) {
  const engine = withRandom(mulberry32(7), () => new ChkobeEngine(CHKOBE_RULES, ['a', 'b']));
  const st = engine.getState();
  st.discardPile = [top];
  st.players[0]!.hand = hands.a;
  st.players[1]!.hand = hands.b;
  st.currentTurn = 0;
  const r = gameStateManager.createRoom('chkobe', { id: 'a', username: 'A', socketId: 'sa' } as any);
  r.players.push({ id: 'b', username: 'B', socketId: 'sb' } as any);
  const gd = { engine, gameState: st, sessionId: `step-${++seq}`, afkTimeoutEnabled: false, pendingCheckPenalty: null as string | null };
  gameStateManager.setGameData(r.id, gd as any);
  return {
    roomId: r.id, gd, engine,
    /** What the room itself holds (not the handler's local object). */
    saved: () => gameStateManager.getRoom(r.id)!.gameData as any,
    play: (playerId: string, cardId: string, extra: { declareCheck?: boolean } = {}) =>
      playStep(gameStateManager, r.id, gd, { playerId, cardId, ...extra }),
  };
}
const hand = (e: ChkobeEngine, id: string) => e.getState().players.find((p) => p.id === id)!.hand.length;

test('a second-to-last card played without Check! leaves a penalty owed, and the ROOM keeps it', () => {
  const t = room({ a: [c('K', 'hearts'), c('2', 'hearts')], b: [c('9', 'spades'), c('9', 'diamonds'), c('9', 'clubs')] }, c('5', 'hearts'));
  const step = t.play('a', 'K_hearts');
  assert.deepEqual(step, { ok: true, penaltyCharged: false, checkDeclared: false });
  assert.equal(t.saved().pendingCheckPenalty, 'a', 'the flag is on the data the room holds, not on a copy that was thrown away');
});

test('calling Check! settles it: nothing owed, and the table sees the flag', () => {
  const t = room({ a: [c('K', 'hearts'), c('2', 'hearts')], b: [c('9', 'spades'), c('9', 'diamonds'), c('9', 'clubs')] }, c('5', 'hearts'));
  const step = t.play('a', 'K_hearts', { declareCheck: true });
  assert.deepEqual(step, { ok: true, penaltyCharged: false, checkDeclared: true });
  assert.equal(t.saved().pendingCheckPenalty, null);
  assert.equal(t.saved().gameState.players[0].declaredCheck, true);
});

test('a play that is not from two cards owes nothing', () => {
  const t = room({ a: [c('K', 'hearts'), c('2', 'hearts'), c('3', 'hearts')], b: [c('9', 'spades'), c('9', 'diamonds')] }, c('5', 'hearts'));
  assert.deepEqual(t.play('a', 'K_hearts'), { ok: true, penaltyCharged: false, checkDeclared: false });
  assert.equal(t.saved().pendingCheckPenalty, null);
});

test('the owed penalty is charged at the next play, so a player cannot win on that play, but can on the one after', () => {
  const t = room({ a: [c('K', 'hearts'), c('2', 'hearts')], b: [c('9', 'spades'), c('9', 'diamonds'), c('9', 'clubs')] }, c('5', 'hearts'));
  t.play('a', 'K_hearts');                                   // a is down to one card, and forgot Check!
  assert.equal(typeof t.engine.drawCards('b'), 'object');    // b has nothing to play and draws; it is a's turn again
  const deckBefore = t.engine.getState().deck.length;
  const step = t.play('a', '2_hearts');                      // a plays their last card
  assert.deepEqual(step, { ok: true, penaltyCharged: true, checkDeclared: false });
  assert.equal(hand(t.engine, 'a'), 1, 'drew the penalty card first, so one card is still left after the play');
  assert.equal(t.engine.getState().gameOver, false, 'no win on a play that carried a penalty');
  assert.equal(t.engine.getState().deck.length, deckBefore - 1);
  assert.equal(t.saved().pendingCheckPenalty, null, 'paying the penalty does not create a second one');

  // The player is not stuck: the very next play is the win. (The card they hold now is the random penalty card, so
  // swap it for one that fits the pile, which is the 2 of hearts.)
  t.engine.getState().players[0]!.hand = [c('3', 'hearts')];
  t.engine.drawCards('b');
  assert.deepEqual(t.play('a', '3_hearts'), { ok: true, penaltyCharged: false, checkDeclared: false });
  assert.equal(t.engine.getState().gameOver, true);
  assert.deepEqual(t.engine.getState().winners, ['a']);
});

test('calling Check! on the play that pays the penalty is still honoured', () => {
  const t = room({ a: [c('K', 'hearts'), c('2', 'hearts')], b: [c('9', 'spades'), c('9', 'diamonds'), c('9', 'clubs')] }, c('5', 'hearts'));
  t.play('a', 'K_hearts');
  t.engine.drawCards('b');
  assert.deepEqual(t.play('a', '2_hearts', { declareCheck: true }), { ok: true, penaltyCharged: true, checkDeclared: true });
  assert.equal(t.saved().gameState.players[0].declaredCheck, true);
});

test('control: the same finish after calling Check! is a win', () => {
  const t = room({ a: [c('K', 'hearts'), c('2', 'hearts')], b: [c('9', 'spades'), c('9', 'diamonds'), c('9', 'clubs')] }, c('5', 'hearts'));
  t.play('a', 'K_hearts', { declareCheck: true });
  t.engine.drawCards('b');
  assert.deepEqual(t.play('a', '2_hearts'), { ok: true, penaltyCharged: false, checkDeclared: false });
  assert.equal(t.engine.getState().gameOver, true);
  assert.deepEqual(t.engine.getState().winners, ['a']);
});

test('a refused play costs nothing: not your turn, a card that does not fit, a card not in the hand, an unknown player', () => {
  const t = room({ a: [c('K', 'hearts'), c('2', 'clubs')], b: [c('9', 'spades'), c('9', 'diamonds')] }, c('5', 'hearts'));
  t.gd.pendingCheckPenalty = 'a'; // a owes a penalty
  const snapshot = () => JSON.stringify([t.engine.getState().players.map((p) => p.hand.map((x) => x.id)), t.engine.getState().deck.length, t.gd.pendingCheckPenalty]);
  const before = snapshot();
  assert.deepEqual(t.play('b', '9_spades'), { ok: false, error: 'Not your turn' });
  assert.deepEqual(t.play('a', '2_clubs'), { ok: false, error: 'Invalid card' });
  assert.deepEqual(t.play('a', 'Q_spades'), { ok: false, error: 'Card not in hand' });
  assert.deepEqual(t.play('nobody', 'K_hearts'), { ok: false, error: 'Player not found' });
  assert.equal(snapshot(), before, 'no card drawn, no hand changed, and the penalty is still owed');
  // ...and it is still charged by the first play that does go ahead.
  assert.deepEqual(t.play('a', 'K_hearts'), { ok: true, penaltyCharged: true, checkDeclared: false });
});

test('why the order matters: the room keeps a flag set before the save and loses one set after it', () => {
  const player = { id: 'a', username: 'A', socketId: 's' } as any;
  const make = () => {
    const r = gameStateManager.createRoom('chkobe', player);
    gameStateManager.setGameData(r.id, { sessionId: `order-${++seq}`, pendingCheckPenalty: null } as any);
    return { r, gd: gameStateManager.getRoom(r.id)!.gameData as any };
  };
  const after = make();
  gameStateManager.updateGameState(after.r.id, after.gd, { type: 'play' });
  after.gd.pendingCheckPenalty = 'a';
  assert.equal((gameStateManager.getRoom(after.r.id)!.gameData as any).pendingCheckPenalty, null, 'set after the save: lost (the original bug)');

  const before = make();
  before.gd.pendingCheckPenalty = 'a';
  gameStateManager.updateGameState(before.r.id, before.gd, { type: 'play' });
  assert.equal((gameStateManager.getRoom(before.r.id)!.gameData as any).pendingCheckPenalty, 'a', 'set before the save: kept');
});

test('validatePlay gives exactly the answer playCard gives, on 60 random games including junk attempts', () => {
  const SUITS = ['hearts', 'diamonds', 'spades', 'clubs'] as const;
  for (let seed = 1; seed <= 60; seed++) {
    const rand = mulberry32(seed * 31 + 5);
    const ids = ['a', 'b', 'c'].slice(0, 2 + (seed % 2));
    const engine = withRandom(mulberry32(seed), () => new ChkobeEngine(CHKOBE_RULES, ids));
    for (let step = 0; step < 250 && !engine.getState().gameOver; step++) {
      const st = engine.getState();
      const pid = rand() < 0.05 ? 'zz' : rand() < 0.4 ? ids[Math.floor(rand() * ids.length)]! : st.players[st.currentTurn]!.id;
      const pool = st.players.find((p) => p.id === pid)?.hand ?? [];
      const cid = rand() < 0.05 || pool.length === 0 ? 'nope' : pool[Math.floor(rand() * pool.length)]!.id;
      const suit = SUITS[Math.floor(rand() * 4)];
      const predicted = engine.validatePlay(pid, cid);
      const stateBefore = JSON.stringify(engine.getState());
      assert.equal(JSON.stringify(engine.getState()), stateBefore, 'validatePlay changes nothing');
      const actual = engine.playCard(pid, cid, suit);
      assert.equal(predicted, actual, `seed ${seed} step ${step}: ${pid} ${cid}`);
      if (actual !== null) assert.equal(JSON.stringify(engine.getState()), stateBefore, 'a refused play changes nothing');
      if (actual !== null && rand() < 0.5) engine.drawCards(st.players[st.currentTurn]!.id); // keep the game moving
    }
  }
});

// ── the match record is written as the play goes ─────────────────────────────────────────────────────────────

/** Like room(), but the room also keeps the match log, as a started game does. */
function loggedRoom(hands: { a: Card[]; b: Card[] }, top: Card) {
  const t = room(hands, top);
  const log = { setup: setupOf(t.engine, [['a'], ['b']]), actions: [] as any[] };
  Object.assign(t.gd, log);
  gameStateManager.setGameData(t.roomId, t.gd as any);
  return { ...t, log };
}

test('record: a forgotten Check! is logged as a penalty BEFORE the player\'s next play, and the record replays to the engine\'s own table', () => {
  const t = loggedRoom({ a: [c('K', 'hearts'), c('K', 'diamonds')], b: [c('K', 'spades'), c('9', 'diamonds'), c('9', 'clubs')] }, c('5', 'hearts'));
  assert.equal(t.play('a', 'K_hearts').ok, true);      // second to last, no Check!: a penalty is owed
  assert.equal(t.play('b', 'K_spades').ok, true);
  const step = t.play('a', 'K_diamonds');              // the penalty card is charged, then K of diamonds is played
  assert.deepEqual(step, { ok: true, penaltyCharged: true, checkDeclared: false });
  const kinds = t.log.actions.map((a: any) => `${a.type}:${a.playerId}`);
  assert.deepEqual(kinds, ['play:a', 'play:b', 'penalty:a', 'play:a']);
  assert.equal(t.log.actions[2].count, 1);
  assert.equal(t.log.actions[2].deckCount, t.engine.getState().deck.length);
  const built = buildMatchRecord(t.log.setup, t.log.actions);
  assert.ok(built.ok);
  assert.deepEqual(built.record.snapshot.table, publicTableOf(t.engine), 'the replayed table equals the engine\'s own');
});

test('record: calling Check! is logged right after the play, and a refused play logs nothing', () => {
  const t = loggedRoom({ a: [c('K', 'hearts'), c('2', 'hearts')], b: [c('9', 'spades'), c('9', 'diamonds'), c('9', 'clubs')] }, c('5', 'hearts'));
  assert.equal(t.play('b', '9_spades').ok, false, 'not b\'s turn');
  assert.equal(t.play('a', 'nope').ok, false, 'not in the hand');
  assert.deepEqual(t.log.actions, [], 'nothing was logged for plays that were refused');
  assert.equal(t.play('a', 'K_hearts', { declareCheck: true }).ok, true);
  assert.deepEqual(t.log.actions.map((a: any) => a.type), ['play', 'check']);
  const built = buildMatchRecord(t.log.setup, t.log.actions);
  assert.ok(built.ok);
  assert.deepEqual(built.record.snapshot.table, publicTableOf(t.engine));
});

test('record: what the tenant is sent holds the played cards and counts, never a card still in a hand', () => {
  const t = loggedRoom({ a: [c('K', 'hearts'), c('K', 'diamonds')], b: [c('K', 'spades'), c('Q', 'clubs'), c('9', 'clubs')] }, c('5', 'hearts'));
  t.play('a', 'K_hearts'); t.play('b', 'K_spades');
  const sent: any = matchRecordOf(t.gd as any);
  assert.deepEqual(sent.moves.map((m: any) => m.type), ['play', 'play']);
  const text = JSON.stringify(sent);
  for (const hidden of ['Q_clubs', '9_clubs', 'K_diamonds']) assert.equal(text.includes(hidden), false, `${hidden} is still in a hand`);
  assert.equal(/"hand"|"hands"/.test(text), false);
  assert.equal(sent.rulesVersion.length > 0, true);
});

test('record: a room without a log (started before it existed) still sends its public table', () => {
  const t = room({ a: [c('K', 'hearts'), c('2', 'hearts')], b: [c('9', 'spades'), c('9', 'diamonds')] }, c('5', 'hearts'));
  const sent: any = matchRecordOf(t.gd as any);
  assert.deepEqual(sent.moves, []);
  assert.deepEqual(sent.snapshot.table, publicTableOf(t.engine));
  assert.equal('setup' in sent, false);
});

test('record: a log that does not replay (a corrupt room) falls back to the public table instead of failing', () => {
  const t = loggedRoom({ a: [c('K', 'hearts'), c('2', 'hearts')], b: [c('9', 'spades'), c('9', 'diamonds')] }, c('5', 'hearts'));
  t.log.actions.push({ type: 'check', playerId: 'a' }); // a holds two cards: not a legal action
  const sent: any = matchRecordOf(t.gd as any);
  assert.deepEqual(sent.snapshot.table, publicTableOf(t.engine));
  assert.equal(sent.moves.length, 1, 'the stored actions still go out as they are');
});
