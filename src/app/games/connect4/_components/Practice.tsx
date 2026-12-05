'use client';

import { useEffect, useReducer } from 'react';
import { legalColumns, status } from '@beta-gamer/connect4';
import { Board } from './Board';
import { Page, Pill, PlayersRow, TurnLine } from './Shell';
import { chooseColumn } from '../_lib/ai';
import type { Level } from '../_lib/ai';
import { humanCanMove, isOver, newPractice, reducePractice } from '../_lib/practice';
import type { Opponent, PracticeState } from '../_lib/practice';

const OPPONENTS: { id: Opponent; label: string }[] = [
  { id: 'easy', label: 'Easy' },
  { id: 'medium', label: 'Medium' },
  { id: 'hard', label: 'Hard' },
  { id: 'friend', label: 'Friend' },
];

/** How long the computer "thinks" before its disc drops. The search itself takes a few milliseconds. */
const THINK_MS = 520;

/** Practice reducer plus the computer's replies. The reply is scheduled here so the reducer stays pure. */
export function usePractice(initial: Opponent = 'medium') {
  const [state, dispatch] = useReducer(reducePractice, initial, newPractice);

  useEffect(() => {
    if (!state.thinking || state.opponent === 'friend') return;
    const level: Level = state.opponent;
    const id = setTimeout(() => {
      const column = chooseColumn(state.game, level);
      if (column !== null) dispatch({ type: 'computer', column });
    }, THINK_MS);
    return () => clearTimeout(id);
  }, [state.thinking, state.game, state.opponent]);

  return { state, dispatch };
}

/** Pure view of a practice game: renders from a state, so it can be tested without timers. */
export function PracticeView({ state, dispatch }: { state: PracticeState; dispatch: (a: Parameters<typeof reducePractice>[1]) => void }) {
  const s = status(state.game);
  const friend = state.opponent === 'friend';
  const canMove = humanCanMove(state);
  const playable = canMove ? legalColumns(state.game) : [];
  const winningCells = s.over && s.reason === 'line' ? s.winningCells : null;
  const turn = state.game.turn;

  let turnText: string;
  if (s.over) turnText = 'Game over';
  else if (friend) turnText = turn === 'red' ? 'Red to move' : 'Yellow to move';
  else if (state.thinking) turnText = 'Computer is thinking…';
  else turnText = 'Your turn';

  const names = friend ? ['Red', 'Yellow'] : ['You', 'Computer'];
  const tag = (disc: 'red' | 'yellow') => (!s.over && turn === disc && !(state.thinking && disc === 'yellow') ? 'To move' : !s.over && state.thinking && disc === 'yellow' ? 'Thinking' : '');

  const verdict = !s.over ? null : s.winner === null ? 'draw' : friend ? 'ended' : s.winner === 'red' ? 'win' : 'lose';
  const headline = !s.over ? '' : s.winner === null ? 'It’s a draw'
    : friend ? `${s.winner === 'red' ? 'Red' : 'Yellow'} wins`
    : s.winner === 'red' ? 'You won' : 'You lost';

  return (
    <>
      <div className="c4-seg" role="group" aria-label="Opponent">
        {OPPONENTS.map((o) => (
          <button key={o.id} type="button" aria-pressed={state.opponent === o.id} onClick={() => dispatch({ type: 'new', opponent: o.id })}>{o.label}</button>
        ))}
      </div>

      <PlayersRow
        players={[
          { name: names[0], disc: 'red', tag: tag('red'), active: !s.over && turn === 'red', emphasis: !s.over && turn === 'red' },
          { name: names[1], disc: 'yellow', tag: tag('yellow'), active: !s.over && turn === 'yellow', emphasis: !s.over && turn === 'yellow' },
        ]}
      />
      <TurnLine disc={s.over ? null : turn} text={turnText} mine={!s.over && !state.thinking && (friend || turn === 'red')} />

      <Board
        rows={state.game.rows}
        cols={state.game.cols}
        cells={state.game.board}
        playable={playable}
        winningCells={winningCells}
        lastMove={state.lastMove}
        drop={state.drop}
        ghost={canMove ? turn : null}
        onDrop={(column) => dispatch({ type: 'drop', column })}
      />

      {state.notice ? (
        <div className="c4-banner" data-tone="err" role="alert">
          <span>{state.notice}</span>
          <button type="button" onClick={() => dispatch({ type: 'dismiss' })} aria-label="Dismiss message">OK</button>
        </div>
      ) : null}

      {s.over ? (
        <section className="c4-card c4-result" data-verdict={verdict ?? undefined} role="status">
          <h2>{headline}</h2>
          <p className="c4-muted">{s.reason === 'draw' ? 'The board is full and nobody made four in a row.' : 'Four in a row.'}</p>
          <div className="c4-actions">
            <button type="button" className="c4-btn" data-variant="primary" onClick={() => dispatch({ type: 'new' })}>Play again</button>
            <button type="button" className="c4-btn" onClick={() => dispatch({ type: 'undo' })} disabled={state.history.length === 0}>Undo last move</button>
          </div>
        </section>
      ) : (
        <div className="c4-toolbar">
          <button type="button" className="c4-btn" data-size="sm" onClick={() => dispatch({ type: 'undo' })} disabled={state.history.length === 0}>Undo</button>
          <button type="button" className="c4-btn" data-size="sm" onClick={() => dispatch({ type: 'new' })} disabled={state.history.length === 0 && !isOver(state)}>New game</button>
        </div>
      )}
    </>
  );
}

export function Practice({ initial = 'medium' }: { initial?: Opponent }) {
  const { state, dispatch } = usePractice(initial);
  return (
    <Page right={<Pill state="practice" />}>
      <PracticeView state={state} dispatch={dispatch} />
    </Page>
  );
}
