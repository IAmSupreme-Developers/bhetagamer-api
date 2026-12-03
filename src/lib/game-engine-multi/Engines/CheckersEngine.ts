export type Player = 'red' | 'black';
export type PieceType = 'man' | 'king';

export interface Piece {
  player: Player;
  type: PieceType;
}

export type Cell = Piece | null;
export type Board = Cell[];

export interface Move {
  from: number;
  to: number;
  captures?: number[];
}

export interface GameResult {
  winner: Player | null;
  isDraw: boolean;
  reason?: string;
}

export class CheckersEngine {
  private board: Board;
  private currentPlayer: Player;
  private moveHistory: Move[];

  constructor() {
    this.board = this.createInitialBoard();
    this.currentPlayer = 'red';
    this.moveHistory = [];
  }

  private createInitialBoard(): Board {
    const board: Board = Array(64).fill(null);

    // Place black pieces (top, rows 0-2)
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 8; col++) {
        if ((row + col) % 2 === 1) {
          const pos = row * 8 + col;
          board[pos] = { player: 'black', type: 'man' };
        }
      }
    }

    // Place red pieces (bottom, rows 5-7)
    for (let row = 5; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        if ((row + col) % 2 === 1) {
          const pos = row * 8 + col;
          board[pos] = { player: 'red', type: 'man' };
        }
      }
    }

    return board;
  }

  getBoard(): Board {
    return [...this.board];
  }

  getCurrentPlayer(): Player {
    return this.currentPlayer;
  }

  getMoveHistory(): Move[] {
    return [...this.moveHistory];
  }

  private positionToRowCol(pos: number): { row: number; col: number } {
    return { row: Math.floor(pos / 8), col: pos % 8 };
  }

  private rowColToPosition(row: number, col: number): number {
    return row * 8 + col;
  }

  private isValidPosition(row: number, col: number): boolean {
    return row >= 0 && row < 8 && col >= 0 && col < 8;
  }

  getValidMoves(position: number): Move[] {
    const piece = this.board[position];
    if (!piece || piece.player !== this.currentPlayer) {
      return [];
    }

    const moves: Move[] = [];
    const { row, col } = this.positionToRowCol(position);

    // Check if there are any mandatory captures first
    const allCaptures = this.getAllCaptures();
    if (allCaptures.length > 0) {
      // Only return captures for this piece - including multi-jump sequences
      const singleJumps = allCaptures.filter(move => move.from === position);
      
      // For each single jump, check if there are follow-up jumps
      const multiJumps: Move[] = [];
      for (const jump of singleJumps) {
        const sequences = this.getMultiJumpSequences(position, jump.to, jump.captures || []);
        multiJumps.push(...sequences);
      }
      
      return multiJumps.length > 0 ? multiJumps : singleJumps;
    }

    // Regular moves (non-capturing)
    const directions = this.getMoveDirections(piece);

    for (const [dRow, dCol] of directions) {
      const newRow = row + dRow;
      const newCol = col + dCol;

      if (this.isValidPosition(newRow, newCol)) {
        const newPos = this.rowColToPosition(newRow, newCol);
        if (this.board[newPos] === null) {
          moves.push({ from: position, to: newPos });
        }
      }
    }

    return moves;
  }

  // Get all possible multi-jump sequences from a position
  private getMultiJumpSequences(
    originalFrom: number,
    currentPos: number,
    capturedSoFar: number[]
  ): Move[] {
    // Simulate the piece being at currentPos
    const piece = this.board[originalFrom];
    if (!piece) return [];

    // Temporarily move piece to check for additional captures
    const tempPiece = this.board[currentPos];
    this.board[currentPos] = piece;
    this.board[originalFrom] = null;
    
    // Temporarily remove captured pieces
    const tempCaptured: (Piece | null)[] = [];
    capturedSoFar.forEach(pos => {
      tempCaptured.push(this.board[pos]);
      this.board[pos] = null;
    });

    const additionalCaptures = this.getCapturesForPiece(currentPos, capturedSoFar);
    
    // Restore board state
    this.board[originalFrom] = piece;
    this.board[currentPos] = tempPiece;
    capturedSoFar.forEach((pos, idx) => {
      this.board[pos] = tempCaptured[idx];
    });

    // If no more captures, return the move so far
    if (additionalCaptures.length === 0) {
      return [{
        from: originalFrom,
        to: currentPos,
        captures: capturedSoFar,
      }];
    }

    // Otherwise, continue exploring multi-jump paths
    const allSequences: Move[] = [];
    for (const nextJump of additionalCaptures) {
      const newCaptured = [...capturedSoFar, ...(nextJump.captures || [])];
      const furtherSequences = this.getMultiJumpSequences(originalFrom, nextJump.to, newCaptured);
      allSequences.push(...furtherSequences);
    }

    return allSequences;
  }

  private getMoveDirections(piece: Piece): number[][] {
    if (piece.type === 'king') {
      return [[-1, -1], [-1, 1], [1, -1], [1, 1]];
    } else {
      // Men can only move forward
      if (piece.player === 'red') {
        return [[-1, -1], [-1, 1]]; // Move up
      } else {
        return [[1, -1], [1, 1]]; // Move down
      }
    }
  }

  private getAllCaptures(): Move[] {
    const captures: Move[] = [];

    for (let pos = 0; pos < 64; pos++) {
      const piece = this.board[pos];
      if (piece && piece.player === this.currentPlayer) {
        const pieceMoves = this.getCapturesForPiece(pos);
        captures.push(...pieceMoves);
      }
    }

    return captures;
  }

  private getCapturesForPiece(position: number, alreadyCaptured: number[] = []): Move[] {
    const piece = this.board[position];
    if (!piece) return [];

    const captures: Move[] = [];
    const { row, col } = this.positionToRowCol(position);
    const directions = this.getCaptureDirections(piece);

    for (const [dRow, dCol] of directions) {
      const midRow = row + dRow;
      const midCol = col + dCol;
      const endRow = row + dRow * 2;
      const endCol = col + dCol * 2;

      if (this.isValidPosition(endRow, endCol)) {
        const midPos = this.rowColToPosition(midRow, midCol);
        const endPos = this.rowColToPosition(endRow, endCol);
        const midPiece = this.board[midPos];

        // Don't capture a piece that was already captured in this sequence
        if (alreadyCaptured.includes(midPos)) {
          continue;
        }

        if (
          midPiece &&
          midPiece.player !== piece.player &&
          this.board[endPos] === null
        ) {
          captures.push({
            from: position,
            to: endPos,
            captures: [midPos],
          });
        }
      }
    }

    return captures;
  }

  private getCaptureDirections(piece: Piece): number[][] {
    if (piece.type === 'king') {
      return [[-1, -1], [-1, 1], [1, -1], [1, 1]];
    } else {
      if (piece.player === 'red') {
        return [[-1, -1], [-1, 1]]; // Can capture forward
      } else {
        return [[1, -1], [1, 1]];
      }
    }
  }

  makeMove(move: Move): boolean {
    const piece = this.board[move.from];
    if (!piece || piece.player !== this.currentPlayer) {
      return false;
    }

    // Validate move
    const validMoves = this.getValidMoves(move.from);
    const isValid = validMoves.some(
      m => m.from === move.from && m.to === move.to
    );

    if (!isValid) {
      return false;
    }

    // Execute move
    this.board[move.to] = piece;
    this.board[move.from] = null;

    // Remove captured pieces
    if (move.captures) {
      move.captures.forEach(pos => {
        this.board[pos] = null;
      });
    }

    // Check for king promotion
    const { row } = this.positionToRowCol(move.to);
    let wasPromoted = false;
    if (piece.type === 'man') {
      if ((piece.player === 'red' && row === 0) || (piece.player === 'black' && row === 7)) {
        this.board[move.to] = { player: piece.player, type: 'king' };
        wasPromoted = true;
      }
    }

    this.moveHistory.push(move);

    // Check for multi-jump - BUT NOT if just promoted (standard checkers rule)
    if (move.captures && move.captures.length > 0 && !wasPromoted) {
      const additionalCaptures = this.getCapturesForPiece(move.to);
      if (additionalCaptures.length === 0) {
        this.switchPlayer();
      }
      // If there are additional captures, same player continues
    } else {
      this.switchPlayer();
    }

    return true;
  }

  private switchPlayer(): void {
    this.currentPlayer = this.currentPlayer === 'red' ? 'black' : 'red';
  }

  checkGameOver(): GameResult {
    // Check if current player has any valid moves
    let hasValidMoves = false;
    for (let pos = 0; pos < 64; pos++) {
      const piece = this.board[pos];
      if (piece && piece.player === this.currentPlayer) {
        const moves = this.getValidMoves(pos);
        if (moves.length > 0) {
          hasValidMoves = true;
          break;
        }
      }
    }

    if (!hasValidMoves) {
      return {
        winner: this.currentPlayer === 'red' ? 'black' : 'red',
        isDraw: false,
        reason: 'No valid moves',
      };
    }

    // Check for insufficient material (no pieces)
    const redPieces = this.board.filter(p => p?.player === 'red').length;
    const blackPieces = this.board.filter(p => p?.player === 'black').length;

    if (redPieces === 0) {
      return { winner: 'black', isDraw: false, reason: 'All pieces captured' };
    }
    if (blackPieces === 0) {
      return { winner: 'red', isDraw: false, reason: 'All pieces captured' };
    }

    // Check for draw (simplified - could add more draw conditions)
    if (this.moveHistory.length > 200) {
      return { winner: null, isDraw: true, reason: 'Move limit reached' };
    }

    return { winner: null, isDraw: false };
  }

  loadState(board: Board, currentPlayer: Player): void {
    this.board = [...board];
    this.currentPlayer = currentPlayer;
  }

  reset(): void {
    this.board = this.createInitialBoard();
    this.currentPlayer = 'red';
    this.moveHistory = [];
  }
}
