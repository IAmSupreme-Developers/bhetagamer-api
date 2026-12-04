import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyMove, initialState, legalMoves, status } from '@beta-gamer/tictactoe';
import type { Mark, TttState } from '@beta-gamer/tictactoe';
import { chooseMove } from '../src/app/games/tictactoe/_lib/ai';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Player = (s: TttState) => number | null;

function play(first: Player, second: Player): Mark | null {
  let s = initialState();
  for (let guard = 0; guard < 20; guard++) {
    const st = status(s);
    if (st.over) return st.winner;
    const cell = (s.turn === 'X' ? first : second)(s);
    assert.notEqual(cell, null);
    const r = applyMove(s, { cell: cell as number });
    assert.ok(r.ok, 'the AI only plays legal moves');
    if (r.ok) s = r.state;
  }
  throw new Error('game did not end');
}

test('no move when the game is over', () => {
  const won: TttState = { board: ['X', 'X', 'X', 'O', 'O', null, null, null, null], turn: 'O' };
  assert.equal(chooseMove(won, 'easy', Math.random), null);
  assert.equal(chooseMove(won, 'unbeatable', Math.random), null);
});

test('unbeatable takes a win in one and blocks a loss in one', () => {
  const win: TttState = { board: ['X', 'X', null, 'O', 'O', null, null, null, null], turn: 'X' };
  assert.equal(chooseMove(win, 'unbeatable', () => 0), 2);
  const block: TttState = { board: ['X', 'X', null, null, 'O', null, null, null, null], turn: 'O' };
  assert.equal(chooseMove(block, 'unbeatable', () => 0), 2);
});

test('easy always plays a legal move', () => {
  const rng = mulberry32(7);
  for (let i = 0; i < 200; i++) {
    let s = initialState();
    while (!status(s).over) {
      const cell = chooseMove(s, 'easy', rng);
      assert.ok(legalMoves(s).some((m) => m.cell === cell));
      const r = applyMove(s, { cell: cell as number });
      assert.ok(r.ok);
      if (r.ok) s = r.state;
    }
  }
});

test('unbeatable never loses to a random player, as X or as O', () => {
  const rng = mulberry32(2024);
  const random: Player = (s) => chooseMove(s, 'easy', rng);
  const smart: Player = (s) => chooseMove(s, 'unbeatable', rng);
  for (let i = 0; i < 150; i++) {
    assert.notEqual(play(smart, random), 'O', 'smart as X lost');
    assert.notEqual(play(random, smart), 'X', 'smart as O lost');
  }
});

test('unbeatable against unbeatable is always a draw', () => {
  const rng = mulberry32(99);
  const smart: Player = (s) => chooseMove(s, 'unbeatable', rng);
  for (let i = 0; i < 20; i++) assert.equal(play(smart, smart), null);
});
