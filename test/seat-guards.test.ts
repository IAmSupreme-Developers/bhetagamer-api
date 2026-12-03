/**
 * The pure rules the socket handlers share: who holds a seat, what a player looks like to others, and when a draw may be accepted.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { holdsSeat, seatOfSocket, publicPlayer, publicPlayers, drawAcceptError } from '../src/lib/games/shared/multi/seat-guards';

const seats = [
  { id: 'p1', socketId: 's1' },
  { id: 'p2', socketId: 's2' },
];

describe('holdsSeat', () => {
  test('true only for the seat this socket holds', () => {
    assert.equal(holdsSeat(seats, 's1', 'p1'), true);
    assert.equal(holdsSeat(seats, 's2', 'p2'), true);
  });

  test('a socket cannot act for someone else\'s seat, and a stranger holds none', () => {
    assert.equal(holdsSeat(seats, 's1', 'p2'), false, 'p1\'s socket naming p2');
    assert.equal(holdsSeat(seats, 's9', 'p1'), false, 'an unseated socket naming p1');
    assert.equal(holdsSeat(seats, 's1', 'nobody'), false);
    assert.equal(holdsSeat([], 's1', 'p1'), false);
  });
});

describe('seatOfSocket', () => {
  test('finds the seat by socket, never by anything the client says', () => {
    assert.equal(seatOfSocket(seats, 's2')?.id, 'p2');
    assert.equal(seatOfSocket(seats, 'other'), undefined);
  });
});

describe('publicPlayer(s): what other people in a room may see', () => {
  const raw = {
    id: '43', socketId: 'secret-socket', username: 'JUSTin', elo: 1210, color: 'red', groupId: 'g1',
    isBot: true, difficulty: 'hard', botId: 'bot1',
  };

  test('keeps who they are and nothing that addresses the seat or marks a bot', () => {
    const p = publicPlayer(raw as any);
    assert.deepEqual(p, { id: '43', username: 'JUSTin', elo: 1210, color: 'red', groupId: 'g1' });
    for (const secret of ['socketId', 'isBot', 'difficulty', 'botId']) assert.equal(secret in p, false, `${secret} must not be sent`);
  });

  test('is a whitelist: a field added to a player later is not sent unless it is added here', () => {
    const p = publicPlayer({ ...raw, somethingNew: 'private' } as any);
    assert.equal('somethingNew' in p, false);
  });

  test('omits optional fields that are not set (no undefined keys)', () => {
    assert.deepEqual(Object.keys(publicPlayer({ id: 'a', username: 'A' })), ['id', 'username']);
  });

  test('works on a whole list and does not change the original', () => {
    const list = [{ ...raw }, { id: '2', socketId: 'x', username: 'B' }];
    const out = publicPlayers(list as any);
    assert.equal(out.length, 2);
    assert.equal(JSON.stringify(out).includes('socketId'), false);
    assert.equal(list[0].socketId, 'secret-socket', 'the room\'s own record is untouched');
  });
});

describe('drawAcceptError: a draw needs a real, recent offer from the other player', () => {
  test('no offer → cannot accept (this is what let a losing player "accept" and take their stake back)', () => {
    assert.match(drawAcceptError(undefined, 'p2', 10)!, /no draw offer/);
  });

  test('your own offer cannot be accepted by you', () => {
    assert.match(drawAcceptError({ by: 'p1', ply: 10 }, 'p1', 10)!, /own draw offer/);
  });

  test('the other player can accept a fresh offer', () => {
    assert.equal(drawAcceptError({ by: 'p1', ply: 10 }, 'p2', 10), null);
  });

  test('the offer survives the offerer\'s own next move (they often move right after offering)', () => {
    assert.equal(drawAcceptError({ by: 'p1', ply: 10 }, 'p2', 11), null);
  });

  test('but lapses once the other player has moved on instead of answering', () => {
    assert.match(drawAcceptError({ by: 'p1', ply: 10 }, 'p2', 12)!, /expired/);
    assert.match(drawAcceptError({ by: 'p1', ply: 10 }, 'p2', 40)!, /expired/);
  });
});
