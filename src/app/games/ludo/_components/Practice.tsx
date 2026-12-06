'use client';

import { useEffect, useState } from 'react';
import { HUMAN_ID, cpuStep, humanMoves, isCpuTurn, isHumanTurn, move, roll, startPractice } from '../_lib/practice';
import type { Practice as PracticeState } from '../_lib/practice';
import { COLOR_HEX } from '../_lib/board';
import { Board } from './Board';
import { Die } from './Die';

/**
 * A whole game on this device against the computer, no server and no token. Every rule comes from @beta-gamer/ludo,
 * so this is the quickest way to try the shared rules in a browser.
 */
export function Practice() {
  const [players, setPlayers] = useState(2);
  const [game, setGame] = useState<PracticeState | null>(null);

  // The computer plays its turn after a short pause so you can follow what it does.
  useEffect(() => {
    if (!game || !isCpuTurn(game)) return;
    const id = setTimeout(() => setGame((g) => (g ? cpuStep(g, Math.random) : g)), 650);
    return () => clearTimeout(id);
  }, [game]);

  if (!game) {
    return (
      <section className="ludo-card" aria-labelledby="ludo-practice-h">
        <h2 id="ludo-practice-h">Practice</h2>
        <p className="ludo-sub">Play against the computer on this device. No server needed.</p>
        <div className="ludo-row">
          <label className="ludo-label" htmlFor="ludo-count">Players</label>
          <select id="ludo-count" className="ludo-field" style={{ width: 'auto' }} value={players} onChange={(e) => setPlayers(Number(e.target.value))}>
            <option value={2}>2</option>
            <option value={3}>3</option>
            <option value={4}>4</option>
          </select>
          <button type="button" className="ludo-btn" data-variant="primary" onClick={() => setGame(startPractice(players))}>Start practice</button>
        </div>
      </section>
    );
  }

  const s = game.state;
  const mine = isHumanTurn(game);
  const movable = humanMoves(game);
  const turn = s.players[s.currentTurn];
  const me = s.players.find((p) => p.id === HUMAN_ID);
  const label = (id: string, color: string) => (id === HUMAN_ID ? 'You (red)' : `Computer ${id.replace('cpu', '')} (${color})`);
  const die = s.dice ?? game.lastDie?.dice ?? null;

  let text: string;
  if (s.gameOver) text = s.winners[0] === HUMAN_ID ? 'You won!' : `Game over: you finished ${me?.rank ? `#${me.rank}` : 'without a place'}.`;
  else if (!mine) text = `${label(turn.id, turn.color)} is playing…`;
  else if (!s.rolled) text = 'Your turn: roll the die.';
  else text = movable.length > 1 ? `You rolled a ${s.dice}. Pick a token to move.` : `You rolled a ${s.dice}. Tap the highlighted token.`;

  return (
    <section className="ludo-card" aria-labelledby="ludo-practice-h">
      <h2 id="ludo-practice-h">Practice</h2>
      <div className="ludo-players" aria-label="Players" style={{ marginBottom: 10 }}>
        {s.players.map((p) => (
          <div key={p.id} className="ludo-player" data-turn={!s.gameOver && turn.id === p.id ? 'true' : undefined}>
            <span className="ludo-dot" style={{ background: COLOR_HEX[p.color].main }} aria-hidden="true" />
            <span>{label(p.id, p.color)}</span>
            {p.rank !== undefined ? <span className="ludo-rank">#{p.rank}</span> : null}
          </div>
        ))}
      </div>
      <div className="ludo-boardwrap">
        <Board state={s} rules={game.rules} movable={movable} onToken={(id) => setGame((g) => (g && humanMoves(g).includes(id) ? move(g, id) : g))} label="Practice board" />
      </div>
      <div className="ludo-controls" style={{ marginTop: 10 }}>
        <Die value={die} />
        <button
          type="button" className="ludo-btn" data-variant="primary"
          disabled={!mine || s.rolled || s.gameOver}
          onClick={() => setGame((g) => (g && isHumanTurn(g) && !g.state.rolled ? roll(g, Math.random) : g))}
        >
          Roll
        </button>
      </div>
      <div className="ludo-status" aria-live="polite">{text}</div>
      <div className="ludo-row" style={{ justifyContent: 'center', marginTop: 8 }}>
        <button type="button" className="ludo-btn" onClick={() => setGame(null)}>New game</button>
      </div>
    </section>
  );
}
