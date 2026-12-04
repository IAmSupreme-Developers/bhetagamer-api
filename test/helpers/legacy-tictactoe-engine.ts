// FROZEN COPY of the pre-package TicTacToeEngine, kept only so test/tictactoe-move.test.ts can prove the
// package-based move logic plays exactly like the old engine. Delete both once the package has shipped a few releases.
export type Player = 'X' | 'O';
export type Cell = Player | null;
export type Board = Cell[];

export interface GameResult {
  winner: Player | null;
  winningLine: number[] | null;
  isDraw: boolean;
}

export class TicTacToeEngine {
  private board: Board;
  private currentPlayer: Player;

  constructor() {
    this.board = Array(9).fill(null);
    this.currentPlayer = 'X';
  }

  getBoard(): Board {
    return [...this.board];
  }

  getCurrentPlayer(): Player {
    return this.currentPlayer;
  }

  makeMove(position: number): boolean {
    if (position < 0 || position > 8 || this.board[position] !== null) {
      return false;
    }

    this.board[position] = this.currentPlayer;
    this.currentPlayer = this.currentPlayer === 'X' ? 'O' : 'X';
    return true;
  }

  checkWinner(): GameResult {
    const winningCombinations = [
      [0, 1, 2], // Top row
      [3, 4, 5], // Middle row
      [6, 7, 8], // Bottom row
      [0, 3, 6], // Left column
      [1, 4, 7], // Middle column
      [2, 5, 8], // Right column
      [0, 4, 8], // Diagonal \
      [2, 4, 6], // Diagonal /
    ];

    for (const combo of winningCombinations) {
      const [a, b, c] = combo;
      if (
        this.board[a] &&
        this.board[a] === this.board[b] &&
        this.board[a] === this.board[c]
      ) {
        return {
          winner: this.board[a] as Player,
          winningLine: combo,
          isDraw: false,
        };
      }
    }

    // Check for draw
    if (this.board.every(cell => cell !== null)) {
      return {
        winner: null,
        winningLine: null,
        isDraw: true,
      };
    }

    // Game still in progress
    return {
      winner: null,
      winningLine: null,
      isDraw: false,
    };
  }

  getAvailableMoves(): number[] {
    return this.board
      .map((cell, index) => (cell === null ? index : -1))
      .filter(index => index !== -1);
  }

  reset(): void {
    this.board = Array(9).fill(null);
    this.currentPlayer = 'X';
  }

  loadState(board: Board, currentPlayer: Player): void {
    this.board = [...board];
    this.currentPlayer = currentPlayer;
  }
}
