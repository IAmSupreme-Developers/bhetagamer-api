/**
 * Words for the Ludo page: pure functions from the client state to plain text, so what the player reads can be
 * tested without rendering anything.
 */
import { legalMoves, nameOf, canRoll, isMyTurn, myRank, turnPlayerId, verdictFor } from './machine';
import type { ClientState, Countdown } from './machine';

export interface Status {
  text: string;
  tone: 'mine' | 'theirs' | 'info' | 'over';
}

const ordinal = (n: number) => (n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`);

/** The headline under the board: whose move it is and what to do. */
export function statusLine(s: ClientState): Status {
  if (s.phase === 'over') return { text: endedText(s), tone: 'over' };
  const c = s.confirmed;
  if (!c) return { text: 'Waiting for the game to start…', tone: 'info' };
  const turnId = turnPlayerId(s);
  const who = nameOf(s, turnId);

  if (s.role === 'spectator') {
    return { text: c.rolled && c.dice !== null ? `${who} rolled a ${c.dice} and is choosing.` : `${who} is about to roll.`, tone: 'theirs' };
  }
  if (!isMyTurn(s)) return { text: `${who || 'Another player'} is playing…`, tone: 'theirs' };
  if (s.pending) return { text: 'Waiting for the server…', tone: 'info' };
  if (!c.rolled) return { text: canRoll(s) ? 'Your turn: roll the die.' : 'Your turn.', tone: 'mine' };
  const n = legalMoves(s).length;
  if (n === 0) return { text: `You rolled a ${c.dice}.`, tone: 'mine' };
  return { text: n === 1 ? `You rolled a ${c.dice}. Tap the highlighted token.` : `You rolled a ${c.dice}. Pick a token to move.`, tone: 'mine' };
}


/**
 * How the game ended, in words that are true for this player. The server's `reason` matters: a game that ends because
 * a player ran out of time or left has a winner who never moved a token, so "all four tokens are home" must not be said.
 */
export function endedText(s: ClientState): string {
  const o = s.outcome;
  if (!o) return 'The game has ended.';
  const v = verdictFor(s);
  const winner = o.winnerId ? nameOf(s, o.winnerId) || 'A player' : null;
  switch (o.reason) {
    case 'game_over':
      if (v === 'win') return 'You won! All four tokens are home.';
      if (v === 'lose') {
        const rank = myRank(s);
        return rank ? `Game over: you finished ${ordinal(rank)}.` : 'Game over: you did not finish in a winning place.';
      }
      return winner ? `${winner} got all four tokens home first.` : 'The game has ended.';
    case 'afk_timeout':
      if (v === 'win') return 'You won: the other player ran out of time.';
      if (v === 'lose') return 'You lost: you did not move in time.';
      return winner ? `${winner} won: the other player ran out of time.` : 'The game ended: a player ran out of time.';
    case 'disconnect':
      if (v === 'win') return 'You won: the other player left the game.';
      if (v === 'lose') return 'You lost: you were disconnected for too long.';
      return winner ? `${winner} won: the other player left the game.` : 'The game ended: a player left.';
    case 'resignation':
      if (v === 'win') return 'You won: the other player resigned.';
      if (v === 'lose') return 'You resigned.';
      return winner ? `${winner} won: the other player resigned.` : 'The game ended: a player resigned.';
    default:
      return winner ? `${winner} won.` : 'The game has ended.';
  }
}

/** The line under the result: the finishing order when there is one, otherwise the reason the game stopped. */
export function resultDetail(s: ClientState): string {
  const o = s.outcome;
  if (!o) return '';
  const order = o.winners.map((id) => nameOf(s, id)).filter(Boolean);
  if (o.reason === 'game_over' && order.length > 0) return `Order of finishing: ${order.join(', ')}`;
  return `Ended by the server: ${o.reason.replace(/_/g, ' ')}. No token had to finish.`;
}

/** One line about the last thing that happened on the board, or null. */
export function lastEventText(s: ClientState): string | null {
  const e = s.confirmed?.lastEvent;
  if (!e) return null;
  const mover = nameOf(s, (e as { playerId?: string }).playerId);
  switch (e.type) {
    case 'rolled': return `${mover} rolled a ${e.dice}.`;
    case 'moved': return e.from === -1 ? `${mover} brought a token out.` : `${mover} moved a token.`;
    case 'stacked': return `${mover} made a stack of ${e.stackSize}.`;
    case 'captured': {
      const victimColor = e.capturedTokenId.split('_')[0];
      const victim = s.confirmed?.players.find(p => p.color === victimColor);
      return `${mover} captured ${victim ? nameOf(s, victim.id) + "'s" : 'a'} token!`;
    }
    case 'finished': return `${mover} got a token home!`;
    default: return null;
  }
}

/** The waiting-room text. */
export function waitingText(s: ClientState): { title: string; body: string } {
  const w = s.waiting;
  switch (w?.kind) {
    case 'queue': return { title: 'Looking for players…', body: 'A game needs 2 to 4 players. It starts about 10 seconds after a second player joins the queue.' };
    case 'host': return { title: 'Your room is open', body: `Share the code ${w.roomCode ?? ''} with the other players. Ludo private rooms start when 4 players have joined.` };
    case 'join':
      if (w.joinProblem === 'not_found') return { title: 'Room not found yet', body: 'The host may not have opened it. Trying again…' };
      if (w.joinProblem === 'full') return { title: 'This room is full', body: 'It already has all four players.' };
      if (w.joinProblem === 'started') return { title: 'This game already started', body: 'It cannot take new players.' };
      if (w.joinProblem === 'wrong_game') return { title: 'Wrong game', body: 'That room code is for a different game.' };
      return { title: 'Joining the room…', body: `Room ${w.roomCode ?? ''}` };
    case 'hosted': return { title: 'Waiting for the organiser', body: 'The match is formed by the organiser’s server. This page starts by itself.' };
    case 'left': return { title: 'You left the queue', body: 'You can look for a match again.' };
    default: return { title: 'Connecting…', body: '' };
  }
}

/** The AFK banner text for a running countdown (the player's own turn is addressed directly). */
export function countdownText(s: ClientState, c: Countdown): string {
  const mine = c.playerId === s.playerId && s.role === 'player';
  const who = nameOf(s, c.playerId) || 'A player';
  if (c.expired) return mine ? 'Time is up. Waiting for the server…' : `${who}’s time is up.`;
  const n = c.secondsLeft;
  const secs = `${n}s`;
  if (mine) {
    if (c.action === 'roll') return `Your turn: roll the die. ${secs} left before you are removed.`;
    if (c.action === 'move') return `Pick a token: ${secs} left before you are removed.`;
    return `Your move: ${secs} left before you are removed.`;
  }
  return `${who} has ${secs} left.`;
}

/** The turn limits the server enforces, as one line for the check panel. */
export function limitsText(s: ClientState): string {
  const l = s.limits;
  if (!l) return 'not sent by this server';
  const sec = (ms: number) => `${Math.round(ms / 100) / 10}s`;
  return `roll ${sec(l.rollMs)} (warning at ${sec(l.rollWarnMs)}), move ${sec(l.moveMs)} (warning at ${sec(l.moveWarnMs)})${l.clamped ? ', cut to the server maximum' : ''}`;
}
