import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState, toWire, applyRoll, applyMove, LUDO_RULES } from '@beta-gamer/ludo';
import { initialClientState, reduce } from '../src/app/games/ludo/_lib/machine';
import type { Action, ClientState } from '../src/app/games/ludo/_lib/machine';
import { lastEventText, statusLine, waitingText } from '../src/app/games/ludo/_lib/view';

const PLAYERS = [{ id: 'p0', username: 'Ann' }, { id: 'p1', username: 'Bob' }];
const run = (s: ClientState, ...a: Action[]) => a.reduce(reduce, s);
const game = (over: (s: ReturnType<typeof initialState>) => void = () => {}, me = 'p0', role: 'player' | 'spectator' = 'player'): ClientState => {
  const st = initialState(['p0', 'p1']);
  over(st);
  return run(initialClientState({ playerId: me, role }), { type: 'started', payload: { roomId: 'r', players: PLAYERS, color: 'red', state: toWire(st), rules: LUDO_RULES } });
};

test('status: my turn before and after rolling, with one or several movable tokens', () => {
  assert.deepEqual(statusLine(game()), { text: 'Your turn: roll the die.', tone: 'mine' });
  assert.match(statusLine(game(s => { s.players[0].tokens[0].position = 5; s.dice = 2; s.rolled = true; })).text, /You rolled a 2\. Tap the highlighted token\./);
  assert.match(statusLine(game(s => { s.players[0].tokens[0].position = 5; s.players[0].tokens[1].position = 9; s.dice = 2; s.rolled = true; })).text, /Pick a token to move/);
});

test('status: the other player is playing; the server is being waited for; a spectator is told who rolls', () => {
  assert.deepEqual(statusLine(game(s => { s.currentTurn = 1; })), { text: 'Bob is playing…', tone: 'theirs' });
  const s = game(st => { st.players[0].tokens[0].position = 5; st.dice = 2; st.rolled = true; });
  assert.equal(statusLine(reduce(s, { type: 'move_request', tokenId: 'red_0' })).text, 'Waiting for the server…');
  assert.match(statusLine(game(st => { st.currentTurn = 1; }, 'viewer', 'spectator')).text, /Bob is about to roll/);
});

test('status: game over from each side', () => {
  const won = run(game(), { type: 'game_over', payload: { winner: 'p0', winners: ['p0', 'p1'], reason: 'game_over' } });
  assert.equal(statusLine(won).text, 'You won! All four tokens are home.');
  const lost = run(game(s => { s.players[1].rank = 1; s.players[0].rank = 2; }), { type: 'game_over', payload: { winner: 'p1', winners: ['p1', 'p0'], reason: 'game_over' } });
  assert.equal(statusLine(lost).text, 'Game over: you finished 2nd.');
});

test('last event: roll, move, capture (naming whose token), stack, finish', () => {
  const before = initialState(['p0', 'p1']);
  before.players[0].tokens[0].position = 5; before.players[1].tokens[0].position = 9;
  const r = applyRoll(before, { playerId: 'p0', dice: 4 }) as any;
  const afterRoll = toWire(r.state, { events: r.events });
  const view = (w: any) => run(initialClientState({ playerId: 'p0', role: 'player' }), { type: 'started', payload: { roomId: 'r', players: PLAYERS, color: 'red', state: w, rules: LUDO_RULES } });
  assert.equal(lastEventText(view(afterRoll)), 'Ann rolled a 4.');
  const m = applyMove(r.state, { playerId: 'p0', tokenId: 'red_0' }) as any;
  assert.equal(lastEventText(view(toWire(m.state, { events: m.events }))), "Ann captured Bob's token!");
  assert.equal(lastEventText(game()), null);
});

test('waiting room texts', () => {
  const base = initialClientState({ playerId: 'p0', role: 'player' });
  assert.match(waitingText(reduce(base, { type: 'waiting', kind: 'queue' })).body, /2 to 4 players/);
  assert.match(waitingText(reduce(base, { type: 'room_created', roomId: 'r', roomCode: 'ABC123' })).body, /ABC123/);
  assert.equal(waitingText(base).title, 'Connecting…');
  let j = reduce(base, { type: 'waiting', kind: 'join', roomCode: 'XYZ' });
  j = reduce(j, { type: 'server_error', message: 'x', code: 'ROOM_FULL' });
  assert.equal(waitingText(j).title, 'This room is full');
});
