export type Player = 'red' | 'yellow';
export type Cell = Player | null;
export type Board = Cell[];

export interface GameResult {
  winner: Player | null;
  winningCells: number[] | null;
  isDraw: boolean;
}

export class Connect4Engine {
  private board: Board;
  private currentPlayer: Player;
  private rows: number = 6;
  private cols: number = 7;

  constructor() {
    this.board = Array(this.rows * this.cols).fill(null);
    this.currentPlayer = 'red';
  }

  getBoard(): Board {
    return [...this.board];
  }

  getCurrentPlayer(): Player {
    return this.currentPlayer;
  }

  getRows(): number {
    return this.rows;
  }

  getCols(): number {
    return this.cols;
  }

  private getPosition(row: number, col: number): number {
    return row * this.cols + col;
  }

  private getRowCol(position: number): { row: number; col: number } {
    return {
      row: Math.floor(position / this.cols),
      col: position % this.cols,
    };
  }

  getValidColumns(): number[] {
    const validCols: number[] = [];
    for (let col = 0; col < this.cols; col++) {
      // Check if top row of this column is empty
      if (this.board[this.getPosition(0, col)] === null) {
        validCols.push(col);
      }
    }
    return validCols;
  }

  dropPiece(column: number): number {
    if (column < 0 || column >= this.cols) {
      return -1;
    }

    // Find the lowest empty row in this column
    for (let row = this.rows - 1; row >= 0; row--) {
      const pos = this.getPosition(row, column);
      if (this.board[pos] === null) {
        this.board[pos] = this.currentPlayer;
        this.switchPlayer();
        return pos;
      }
    }

    return -1; // Column is full
  }

  private switchPlayer(): void {
    this.currentPlayer = this.currentPlayer === 'red' ? 'yellow' : 'red';
  }

  checkWinner(): GameResult {
    // Check horizontal
    for (let row = 0; row < this.rows; row++) {
      for (let col = 0; col <= this.cols - 4; col++) {
        const cells = [
          this.getPosition(row, col),
          this.getPosition(row, col + 1),
          this.getPosition(row, col + 2),
          this.getPosition(row, col + 3),
        ];
        const winner = this.checkLine(cells);
        if (winner) {
          return { winner, winningCells: cells, isDraw: false };
        }
      }
    }

    // Check vertical
    for (let row = 0; row <= this.rows - 4; row++) {
      for (let col = 0; col < this.cols; col++) {
        const cells = [
          this.getPosition(row, col),
          this.getPosition(row + 1, col),
          this.getPosition(row + 2, col),
          this.getPosition(row + 3, col),
        ];
        const winner = this.checkLine(cells);
        if (winner) {
          return { winner, winningCells: cells, isDraw: false };
        }
      }
    }

    // Check diagonal (down-right)
    for (let row = 0; row <= this.rows - 4; row++) {
      for (let col = 0; col <= this.cols - 4; col++) {
        const cells = [
          this.getPosition(row, col),
          this.getPosition(row + 1, col + 1),
          this.getPosition(row + 2, col + 2),
          this.getPosition(row + 3, col + 3),
        ];
        const winner = this.checkLine(cells);
        if (winner) {
          return { winner, winningCells: cells, isDraw: false };
        }
      }
    }

    // Check diagonal (down-left)
    for (let row = 0; row <= this.rows - 4; row++) {
      for (let col = 3; col < this.cols; col++) {
        const cells = [
          this.getPosition(row, col),
          this.getPosition(row + 1, col - 1),
          this.getPosition(row + 2, col - 2),
          this.getPosition(row + 3, col - 3),
        ];
        const winner = this.checkLine(cells);
        if (winner) {
          return { winner, winningCells: cells, isDraw: false };
        }
      }
    }

    // Check for draw
    if (this.board.every(cell => cell !== null)) {
      return { winner: null, winningCells: null, isDraw: true };
    }

    return { winner: null, winningCells: null, isDraw: false };
  }

  private checkLine(cells: number[]): Player | null {
    const first = this.board[cells[0]];
    if (!first) return null;

    if (cells.every(cell => this.board[cell] === first)) {
      return first;
    }

    return null;
  }

  loadState(board: Board, currentPlayer: Player): void {
    this.board = [...board];
    this.currentPlayer = currentPlayer;
  }

  reset(): void {
    this.board = Array(this.rows * this.cols).fill(null);
    this.currentPlayer = 'red';
  }
}
