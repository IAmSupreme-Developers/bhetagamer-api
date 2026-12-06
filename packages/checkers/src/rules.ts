import type { Player } from './types';

export const BOARD_SIZE = 8;
export const SQUARES = 64;
export const FIRST_PLAYER: Player = 'red';
export const PIECES_PER_SIDE = 12;
/** A draw is declared after this many plies with no capture and no man move. */
export const NO_PROGRESS_PLIES = 80;

/** Human-readable rules. The README must contain every line, so docs cannot drift from code (a test checks it). */
export const RULES = Object.freeze({
  boardSize: BOARD_SIZE,
  firstPlayer: FIRST_PLAYER,
  piecesPerSide: PIECES_PER_SIDE,
  noProgressPlies: NO_PROGRESS_PLIES,
  description: Object.freeze([
    'Two players, red and black, take turns. Red plays first from the bottom of the board (rows 5 to 7); black starts at the top (rows 0 to 2).',
    'The board is 8 by 8 and play is on the dark squares only: the squares where row + column is odd. Each side starts with 12 men.',
    'A man moves one step diagonally forward onto an empty square. Red moves up the board and black moves down.',
    'A king moves one step diagonally in any of the four directions. Kings do not fly.',
    'A capture jumps diagonally over one opposing piece onto the empty square just beyond it. Men capture forward only; kings capture in all four directions.',
    'Capturing is mandatory: if any piece of the side to move can capture, only capture moves are legal.',
    'A capture must keep going while the same piece can jump again. The whole chain is one move, and when a chain can go several ways, each route is a different move.',
    'Captured pieces stay on the board until the chain ends: they block landing squares and cannot be jumped twice.',
    'A man that reaches the far row becomes a king, and its move ends there.',
    'A player who has no legal move loses.',
    `If ${NO_PROGRESS_PLIES} plies pass with no capture and no man moving, the game is a draw.`,
    'A move names the piece, every square it lands on and every piece it captures. A server never trusts the captures a client sends: it matches the move against the legal moves and applies its own.',
  ]),
});
