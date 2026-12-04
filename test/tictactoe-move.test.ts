import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playMove } from '../src/lib/games/tictactoe/move';
import { TicTacToeEngine as LegacyEngine } from './helpers/legacy-tictactoe-engine';
import type { Cell, Mark } from '@beta-gamer/tictactoe';

const X = 'X' as const;
const O = 'O' as const;
const _ = null;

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

test('a legal move returns the new board and the other player to move', () => {
  const out = playMove(new Array<Cell>(9).fill(null), 'X', 4);
  assert.deepEqual(out, { board: [_, _, _, _, X, _, _, _, _], currentPlayer: 'O', winner: null, winningLine: null, isDraw: false });
});

test('a winning move reports the winner and the line', () => {
  const out = playMove([X, X, _, O, O, _, _, _, _], 'X', 2);
  assert.deepEqual(out, { board: [X, X, X, O, O, _, _, _, _], currentPlayer: 'O', winner: 'X', winningLine: [0, 1, 2], isDraw: false });
});

test('the last cell with no line is a draw', () => {
  const out = playMove([X, O, X, X, O, O, O, X, _], 'X', 8);
  assert.equal(out?.isDraw, true);
  assert.equal(out?.winner, null);
  assert.equal(out?.winningLine, null);
});

test('occupied, out of range, non-integer and after-game-over moves return null', () => {
  assert.equal(playMove([X, _, _, _, _, _, _, _, _], 'O', 0), null);
  for (const bad of [-1, 9, 1.5, NaN]) assert.equal(playMove(new Array<Cell>(9).fill(null), 'X', bad), null, String(bad));
  assert.equal(playMove([X, X, X, O, O, _, _, _, _], 'O', 5), null);
});

test('does not mutate the stored board it is given', () => {
  const stored: Cell[] = [X, _, _, _, _, _, _, _, _];
  const copy = stored.slice();
  playMove(stored, 'O', 4);
  assert.deepEqual(stored, copy);
});

test('stored data survives a JSON round trip between moves, as the handler does', () => {
  let board: Cell[] = new Array<Cell>(9).fill(null);
  let turn: Mark = 'X';
  for (const cell of [0, 3, 1, 4, 2]) {
    const out = playMove(board, turn, cell);
    assert.ok(out);
    const stored = JSON.parse(JSON.stringify(out));
    board = stored.board;
    turn = stored.currentPlayer;
    if (cell === 2) assert.deepEqual([stored.winner, stored.winningLine], ['X', [0, 1, 2]]);
  }
});

test('plays exactly like the pre-package engine on 500 random games, including junk input', () => {
  for (let seed = 1; seed <= 500; seed++) {
    const rand = mulberry32(seed);
    const old = new LegacyEngine();
    let board: Cell[] = new Array<Cell>(9).fill(null);
    let turn: Mark = 'X';
    let guard = 0;
    while (!old.checkWinner().winner && !old.checkWinner().isDraw) {
      assert.ok(++guard < 200);
      const position = rand() < 0.15 ? [-1, 9, 10, 1.5, NaN][Math.floor(rand() * 5)]! : Math.floor(rand() * 9);
      const accepted = old.makeMove(position);
      const out = playMove(board, turn, position);
      assert.equal(out !== null, accepted, `seed ${seed} position ${position}`);
      if (!out) continue;
      board = out.board;
      turn = out.currentPlayer;
      const expected = old.checkWinner();
      assert.deepEqual(board, old.getBoard());
      assert.equal(turn, old.getCurrentPlayer());
      assert.deepEqual({ winner: out.winner, winningLine: out.winningLine, isDraw: out.isDraw }, expected);
    }
  }
});
