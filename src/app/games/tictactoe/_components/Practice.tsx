'use client';

import { useEffect, useState } from 'react';
import { applyMove, initialState, legalMoves, status } from '@beta-gamer/tictactoe';
import type { Mark, TttState } from '@beta-gamer/tictactoe';
import { Board } from './Board';
import { chooseMove, Level } from '../_lib/ai';

type Opponent = 'computer' | 'friend';

/**
 * Play on this device with no account and no server, straight on the shared rules package: the same
 * applyMove / legalMoves / status the live server runs.
 */
export function Practice() {
  const [opponent, setOpponent] = useState<Opponent>('computer');
  const [level, setLevel] = useState<Level>('unbeatable');
  const [mine, setMine] = useState<Mark>('X');
  const [game, setGame] = useState<TttState>(() => initialState());
  const [round, setRound] = useState(0);

  const result = status(game);
  const computerMark: Mark = mine === 'X' ? 'O' : 'X';
  const computersTurn = opponent === 'computer' && !result.over && game.turn === computerMark;

  // The computer answers after a short beat so the move is easy to follow.
  useEffect(() => {
    if (!computersTurn) return;
    const id = setTimeout(() => {
      setGame((g) => {
        if (status(g).over || g.turn !== computerMark) return g;
        const cell = chooseMove(g, level, Math.random);
        if (cell === null) return g;
        const r = applyMove(g, { cell });
        return r.ok ? r.state : g;
      });
    }, 450);
    return () => clearTimeout(id);
  }, [computersTurn, computerMark, level, game, round]);

  const play = (cell: number) => {
    if (computersTurn) return;
    setGame((g) => {
      const r = applyMove(g, { cell });
      return r.ok ? r.state : g;
    });
  };

  const restart = (next?: { opponent?: Opponent; level?: Level; mine?: Mark }) => {
    if (next?.opponent) setOpponent(next.opponent);
    if (next?.level) setLevel(next.level);
    if (next?.mine) setMine(next.mine);
    setGame(initialState());
    setRound((n) => n + 1);
  };

  let text: string;
  if (result.over) {
    if (result.winner === null) text = 'It’s a draw';
    else if (opponent === 'friend') text = `${result.winner} wins`;
    else text = result.winner === mine ? 'You win!' : 'The computer wins';
  } else if (opponent === 'friend') text = `${game.turn} to move`;
  else text = computersTurn ? 'Computer is thinking…' : 'Your turn';

  const playable = result.over || computersTurn ? [] : legalMoves(game).map((m) => m.cell);

  return (
    <section className="ttt-card" aria-labelledby="ttt-practice-h">
      <h2 id="ttt-practice-h">Practice</h2>
      <p className="ttt-sub">Play here on your device. No account, no server.</p>

      <div className="ttt-row" style={{ justifyContent: 'flex-start' }}>
        <div>
          <div className="ttt-label" id="ttt-opp-l">Opponent</div>
          <div className="ttt-seg" role="group" aria-labelledby="ttt-opp-l">
            <button type="button" aria-pressed={opponent === 'computer'} onClick={() => restart({ opponent: 'computer' })}>Computer</button>
            <button type="button" aria-pressed={opponent === 'friend'} onClick={() => restart({ opponent: 'friend' })}>Friend</button>
          </div>
        </div>
        {opponent === 'computer' ? (
          <>
            <div>
              <div className="ttt-label" id="ttt-lvl-l">Level</div>
              <div className="ttt-seg" role="group" aria-labelledby="ttt-lvl-l">
                <button type="button" aria-pressed={level === 'easy'} onClick={() => restart({ level: 'easy' })}>Easy</button>
                <button type="button" aria-pressed={level === 'unbeatable'} onClick={() => restart({ level: 'unbeatable' })}>Unbeatable</button>
              </div>
            </div>
            <div>
              <div className="ttt-label" id="ttt-side-l">You play</div>
              <div className="ttt-seg" role="group" aria-labelledby="ttt-side-l">
                <button type="button" aria-pressed={mine === 'X'} onClick={() => restart({ mine: 'X' })}>X (first)</button>
                <button type="button" aria-pressed={mine === 'O'} onClick={() => restart({ mine: 'O' })}>O</button>
              </div>
            </div>
          </>
        ) : null}
      </div>

      <p className="ttt-status" role="status" aria-live="polite">{text}</p>
      <Board
        cells={game.board}
        playable={playable}
        winningLine={result.over ? result.winningLine : null}
        ghost={opponent === 'computer' ? mine : game.turn}
        onPlay={play}
      />
      <div className="ttt-row">
        <button type="button" className="ttt-btn" data-variant="primary" onClick={() => restart()}>New game</button>
      </div>
    </section>
  );
}
