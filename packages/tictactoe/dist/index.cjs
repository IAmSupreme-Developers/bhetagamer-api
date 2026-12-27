'use strict';

// src/rules.ts
var BOARD_SIZE = 9;
var FIRST_MARK = "X";
var WINNING_LINES = Object.freeze([
  Object.freeze([0, 1, 2]),
  Object.freeze([3, 4, 5]),
  Object.freeze([6, 7, 8]),
  Object.freeze([0, 3, 6]),
  Object.freeze([1, 4, 7]),
  Object.freeze([2, 5, 8]),
  Object.freeze([0, 4, 8]),
  Object.freeze([2, 4, 6])
]);
var RULES = Object.freeze({
  boardSize: BOARD_SIZE,
  firstMark: FIRST_MARK,
  description: Object.freeze([
    "Two players, X and O, take turns marking an empty cell of a 3x3 board. X moves first.",
    "The first player to mark three cells in a row, column or diagonal wins.",
    "If all nine cells are marked and nobody has a line, the game is a draw.",
    "No moves are accepted after the game is over."
  ])
});

// src/version.ts
var RULES_VERSION = "0.1.2";

// src/game.ts
function initialState() {
  return { board: new Array(BOARD_SIZE).fill(null), turn: FIRST_MARK };
}
function otherMark(mark) {
  return mark === "X" ? "O" : "X";
}
function isTttState(value) {
  if (typeof value !== "object" || value === null) return false;
  const v = value;
  if (v.turn !== "X" && v.turn !== "O") return false;
  if (!Array.isArray(v.board) || v.board.length !== BOARD_SIZE) return false;
  return v.board.every((c) => c === null || c === "X" || c === "O");
}
function status(state) {
  for (const line of WINNING_LINES) {
    const [a, b, c] = line;
    const mark = state.board[a];
    if (mark && mark === state.board[b] && mark === state.board[c]) {
      return { over: true, winner: mark, reason: "line", winningLine: [a, b, c] };
    }
  }
  if (state.board.every((cell) => cell !== null)) {
    return { over: true, winner: null, reason: "draw", winningLine: null };
  }
  return { over: false };
}
function legalMoves(state) {
  if (status(state).over) return [];
  const moves = [];
  for (let cell = 0; cell < BOARD_SIZE; cell++) {
    if (state.board[cell] === null) moves.push({ cell });
  }
  return moves;
}
function applyMove(state, move) {
  if (status(state).over) return { ok: false, reason: "game_over" };
  const cell = move == null ? void 0 : move.cell;
  if (typeof cell !== "number" || !Number.isInteger(cell) || cell < 0 || cell >= BOARD_SIZE) {
    return { ok: false, reason: "bad_cell" };
  }
  if (state.board[cell] !== null) return { ok: false, reason: "occupied" };
  const board = state.board.slice();
  board[cell] = state.turn;
  return {
    ok: true,
    state: { board, turn: otherMark(state.turn) },
    events: [{ type: "placed", mark: state.turn, cell }]
  };
}
function buildMatchRecord(moves) {
  let state = initialState();
  for (let i = 0; i < moves.length; i++) {
    const result = applyMove(state, { cell: moves[i] });
    if (!result.ok) return { ok: false, reason: result.reason, at: i };
    state = result.state;
  }
  return { ok: true, record: { moves: moves.slice(), snapshot: state, rulesVersion: RULES_VERSION } };
}

// src/tictactoe.ts
var TicTacToe = class {
  constructor(state) {
    if (state !== void 0 && !isTttState(state)) throw new TypeError("Invalid tic-tac-toe state");
    this.current = state ? copy(state) : initialState();
  }
  /** Legal moves for the player to move. */
  moves() {
    return legalMoves(this.current);
  }
  /** Play a move (a { cell } object or a bare cell number). Returns the result and updates the game on success. */
  move(move) {
    const result = applyMove(this.current, typeof move === "number" ? { cell: move } : move);
    if (result.ok) this.current = result.state;
    return result;
  }
  turn() {
    return this.current.turn;
  }
  board() {
    return this.current.board.slice();
  }
  status() {
    return status(this.current);
  }
  isGameOver() {
    return status(this.current).over;
  }
  /** A plain-JSON copy of the state, safe to store or send. */
  state() {
    return copy(this.current);
  }
  load(state) {
    if (!isTttState(state)) throw new TypeError("Invalid tic-tac-toe state");
    this.current = copy(state);
  }
  reset() {
    this.current = initialState();
  }
};
function copy(state) {
  return { board: state.board.slice(), turn: state.turn };
}

exports.BOARD_SIZE = BOARD_SIZE;
exports.FIRST_MARK = FIRST_MARK;
exports.RULES = RULES;
exports.RULES_VERSION = RULES_VERSION;
exports.TicTacToe = TicTacToe;
exports.WINNING_LINES = WINNING_LINES;
exports.applyMove = applyMove;
exports.buildMatchRecord = buildMatchRecord;
exports.initialState = initialState;
exports.isTttState = isTttState;
exports.legalMoves = legalMoves;
exports.otherMark = otherMark;
exports.status = status;
//# sourceMappingURL=index.cjs.map
//# sourceMappingURL=index.cjs.map