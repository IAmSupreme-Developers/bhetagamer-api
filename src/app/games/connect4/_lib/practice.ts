/**
 * Practice mode as a pure reducer: a local game against the computer or a friend on the same device. No server.
 * Every rule comes from @beta-gamer/connect4; this file only keeps the history (for undo) and the animation hints.
 *
 * Against the computer the person always plays red and moves first.
 */
import { applyMove, initialState, status } from '@beta-gamer/connect4';
import type { C4State } from '@beta-gamer/connect4';
import type { Drop } from './machine';

export type Opponent = 'easy' | 'medium' | 'hard' | 'friend';

interface Snapshot {
  game: C4State;
  lastMove: number | null;
}

export interface PracticeState {
  game: C4State;
  opponent: Opponent;
  history: Snapshot[];
  /** True while the computer owes a reply: the screen should show it thinking and call the AI. */
  thinking: boolean;
  lastMove: number | null;
  drop: Drop | null;
  dropSeq: number;
  notice: string | null;
}

export type PracticeAction =
  | { type: 'drop'; column: number }
  | { type: 'computer'; column: number }
  | { type: 'new'; opponent?: Opponent }
  | { type: 'undo' }
  | { type: 'dismiss' };

export function newPractice(opponent: Opponent = 'medium'): PracticeState {
  return { game: initialState(), opponent, history: [], thinking: false, lastMove: null, drop: null, dropSeq: 0, notice: null };
}

export function isOver(state: PracticeState): boolean {
  return status(state.game).over;
}

/** May a person drop a disc right now? */
export function humanCanMove(state: PracticeState): boolean {
  if (isOver(state) || state.thinking) return false;
  return state.opponent === 'friend' || state.game.turn === 'red';
}

const REJECT_TEXT: Record<string, string> = {
  column_full: 'That column is full.',
  bad_column: 'That is not a column on the board.',
  game_over: 'The game is over.',
};

function play(state: PracticeState, column: number, thinkingAfter: boolean): PracticeState {
  const result = applyMove(state.game, { column });
  if (!result.ok) return { ...state, notice: REJECT_TEXT[result.reason] ?? 'That move is not allowed.' };
  const index = result.events[0].index;
  const over = status(result.state).over;
  return {
    ...state,
    game: result.state,
    history: [...state.history, { game: state.game, lastMove: state.lastMove }],
    lastMove: index,
    drop: { index, disc: result.events[0].disc, seq: state.dropSeq + 1 },
    dropSeq: state.dropSeq + 1,
    thinking: thinkingAfter && !over,
    notice: null,
  };
}

export function reducePractice(state: PracticeState, action: PracticeAction): PracticeState {
  switch (action.type) {
    case 'drop':
      if (!humanCanMove(state)) return state;
      return play(state, action.column, state.opponent !== 'friend');

    case 'computer':
      if (!state.thinking || state.opponent === 'friend' || state.game.turn !== 'yellow') return state;
      return play(state, action.column, false);

    case 'new':
      return newPractice(action.opponent ?? state.opponent);

    case 'undo': {
      if (state.history.length === 0) return state;
      let history = state.history.slice();
      let last = history.pop() as Snapshot;
      // Against the computer, step back to the person's own turn (their move and the reply).
      if (state.opponent !== 'friend') {
        while (last.game.turn !== 'red' && history.length > 0) last = history.pop() as Snapshot;
      }
      return { ...state, game: last.game, lastMove: last.lastMove, history, thinking: false, drop: null, notice: null };
    }

    case 'dismiss':
      return state.notice ? { ...state, notice: null } : state;
  }
}
