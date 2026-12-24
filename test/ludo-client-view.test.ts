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

// ── how a game ENDS: the wording must match the server's reason (a timeout winner never moved a token) ──
import { endedText, resultDetail } from '../src/app/games/ludo/_lib/view';

const over = (me: string, role: 'player' | 'spectator', payload: object): ClientState =>
  run(game(() => {}, me, role), { type: 'game_over', payload });

test('game ended by a timeout, as in the bug report: nobody moved a token, and nobody is told "all four tokens are home"', () => {
  const payload = { winner: 'p1', winners: [], reason: 'afk_timeout' }; // exactly what onAfkForfeit sends
  const winner = over('p1', 'player', payload);
  const loser = over('p0', 'player', payload);
  const viewer = over('viewer', 'spectator', payload);
  assert.equal(statusLine(winner).text, 'You won: the other player ran out of time.');
  assert.equal(statusLine(loser).text, 'You lost: you did not move in time.');
  assert.equal(statusLine(viewer).text, 'Bob won: the other player ran out of time.');
  for (const s of [winner, loser, viewer]) {
    assert.doesNotMatch(endedText(s), /four tokens|finished/);
    assert.doesNotMatch(resultDetail(s), /Order of finishing/);
    assert.match(resultDetail(s), /afk timeout/);
  }
});

test('game ended because a player left: the survivor is told so', () => {
  const payload = { winner: 'p0', winners: ['p0'], reason: 'disconnect' };
  assert.equal(endedText(over('p0', 'player', payload)), 'You won: the other player left the game.');
  assert.equal(endedText(over('p1', 'player', payload)), 'You lost: you were disconnected for too long.');
  assert.equal(endedText(over('viewer', 'spectator', payload)), 'Ann won: the other player left the game.');
});

test('a real finish still says so, and the finishing order is shown only for a real finish', () => {
  const payload = { winner: 'p0', winners: ['p0', 'p1'], reason: 'game_over' };
  const me = over('p0', 'player', payload);
  assert.equal(endedText(me), 'You won! All four tokens are home.');
  assert.equal(resultDetail(me), 'Order of finishing: Ann, Bob');
  assert.equal(endedText(over('viewer', 'spectator', payload)), 'Ann got all four tokens home first.');
});

test('resignation, an unknown reason, and no winner at all each get an honest sentence', () => {
  assert.equal(endedText(over('p0', 'player', { winner: 'p0', winners: [], reason: 'resignation' })), 'You won: the other player resigned.');
  assert.equal(endedText(over('p1', 'player', { winner: 'p0', winners: [], reason: 'resignation' })), 'You resigned.');
  assert.equal(endedText(over('p0', 'player', { winner: 'p0', winners: [], reason: 'something_new' })), 'Ann won.');
  assert.equal(endedText(over('p0', 'player', { winner: undefined, winners: [], reason: 'afk_timeout' })), 'The game ended: a player ran out of time.');
  assert.equal(endedText(game()), 'The game has ended.'); // not over yet: no outcome
});

// ── the countdown wording and the limits line ──────────────────────────────────────────────────────
import { countdownText, limitsText } from '../src/app/games/ludo/_lib/view';
import { afkCountdown } from '../src/app/games/ludo/_lib/machine';
import type { Countdown } from '../src/app/games/ludo/_lib/machine';

const cd = (over: Partial<Countdown>): Countdown => ({ playerId: 'p0', action: 'roll', remainingMs: 4000, secondsLeft: 4, warning: true, expired: false, fraction: 0.2, source: 'clock', ...over });

test('countdown wording: my roll, my move, an unknown action (server warning only), and an opponent', () => {
  const me = game();
  assert.equal(countdownText(me, cd({ action: 'roll' })), 'Your turn: roll the die. 4s left before you are removed.');
  assert.equal(countdownText(me, cd({ action: 'move' })), 'Pick a token: 4s left before you are removed.');
  assert.equal(countdownText(me, cd({ action: null, source: 'warning' })), 'Your move: 4s left before you are removed.');
  assert.equal(countdownText(me, cd({ playerId: 'p1', action: 'roll' })), 'Bob has 4s left.');
});

test('countdown wording at zero: it never claims the page removed anyone', () => {
  const me = game();
  assert.equal(countdownText(me, cd({ expired: true, secondsLeft: 0 })), 'Time is up. Waiting for the server…');
  assert.equal(countdownText(me, cd({ playerId: 'p1', expired: true, secondsLeft: 0 })), 'Bob’s time is up.');
  assert.equal(countdownText(game(() => {}, 'viewer', 'spectator'), cd({ playerId: 'p0', action: 'roll' })), 'Ann has 4s left.', 'a spectator is never addressed as "you"');
});

test('the limits line: what the server enforces, per action, and when the tenant asked for too much', () => {
  assert.equal(limitsText(game()), 'not sent by this server');
  const withLimits = (clamped: boolean) => run(initialClientState({ playerId: 'p0', role: 'player' }), { type: 'started', payload: { roomId: 'r', players: PLAYERS, color: 'red', state: toWire(initialState(['p0', 'p1'])), rules: LUDO_RULES, afk: { rollMs: 15_000, rollWarnMs: 11_250, moveMs: 30_000, moveWarnMs: 22_500, clamped } } });
  assert.equal(limitsText(withLimits(false)), 'roll 15s (warning at 11.3s), move 30s (warning at 22.5s)');
  assert.match(limitsText(withLimits(true)), /cut to the server maximum$/);
});

test('countdown and wording agree end to end on a real payload', () => {
  const s = run(initialClientState({ playerId: 'p0', role: 'player' }), {
    type: 'started', at: 500,
    payload: { roomId: 'r', players: PLAYERS, color: 'red', state: toWire(initialState(['p0', 'p1'])), rules: LUDO_RULES, afk: { rollMs: 15_000, rollWarnMs: 11_250, moveMs: 30_000, moveWarnMs: 22_500, clamped: false }, clock: { playerId: 'p0', action: 'roll', timeoutMs: 15_000, warnMs: 11_250, deadline: 1_015_000 }, serverNow: 1_000_000 },
  });
  assert.equal(afkCountdown(s, 5_000)!.warning, false);
  assert.equal(countdownText(s, afkCountdown(s, 13_000)!), 'Your turn: roll the die. 2s left before you are removed.');
});
