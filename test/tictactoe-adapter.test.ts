import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TicTacToeEngine } from '../src/lib/game-engine-multi/Engines/TicTacToeEngine';
import { TicTacToeEngine as LegacyEngine } from './helpers/legacy-tictactoe-engine';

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

test('adapter matches the pre-package engine on 500 random games, including bad input', () => {
  for (let seed = 1; seed <= 500; seed++) {
    const rand = mulberry32(seed);
    const next = new TicTacToeEngine();
    const old = new LegacyEngine();
    let guard = 0;
    while (!old.checkWinner().winner && !old.checkWinner().isDraw) {
      assert.ok(++guard < 200);
      // Mix legal picks with junk (occupied, out of range, fractional) to compare rejections too.
      const roll = rand();
      let position: number;
      if (roll < 0.15) position = [-1, 9, 10, 1.5, NaN][Math.floor(rand() * 5)]!;
      else position = Math.floor(rand() * 9);
      assert.equal(next.makeMove(position), old.makeMove(position), `seed ${seed} position ${position}`);
      assert.deepEqual(next.getBoard(), old.getBoard());
      assert.equal(next.getCurrentPlayer(), old.getCurrentPlayer());
      assert.deepEqual(next.checkWinner(), old.checkWinner());
      assert.deepEqual(next.getAvailableMoves(), old.getAvailableMoves());
    }
  }
});

test('loadState rebuilds the same engine from plain data, like the socket handler does', () => {
  const a = new TicTacToeEngine();
  a.makeMove(4); a.makeMove(0); a.makeMove(8);
  const b = new TicTacToeEngine();
  b.loadState(a.getBoard(), a.getCurrentPlayer());
  assert.deepEqual(b.getBoard(), a.getBoard());
  assert.equal(b.getCurrentPlayer(), 'O');
  assert.equal(b.makeMove(1), true);
  assert.equal(b.makeMove(1), false);
});

test('documented change: no moves are accepted after the game is over', () => {
  const e = new TicTacToeEngine();
  for (const p of [0, 3, 1, 4, 2]) assert.equal(e.makeMove(p), true);
  assert.deepEqual(e.checkWinner(), { winner: 'X', winningLine: [0, 1, 2], isDraw: false });
  assert.equal(e.makeMove(8), false);
});
