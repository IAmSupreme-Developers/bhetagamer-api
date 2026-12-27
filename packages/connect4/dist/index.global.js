var BetaGamerConnect4 = (function (exports) {
  'use strict';

  // src/board.ts
  function cellIndex(row, col, cols) {
    return row * cols + col;
  }
  function cellRowCol(index, cols) {
    return { row: Math.floor(index / cols), col: index % cols };
  }
  function mirrorColumn(column, cols) {
    return cols - 1 - column;
  }
  function mirrorIndex(index, cols) {
    const { row, col } = cellRowCol(index, cols);
    return cellIndex(row, mirrorColumn(col, cols), cols);
  }
  function landingRow(state, column) {
    if (typeof column !== "number" || !Number.isInteger(column) || column < 0 || column >= state.cols) return -1;
    for (let row = state.rows - 1; row >= 0; row--) {
      if (state.board[cellIndex(row, column, state.cols)] === null) return row;
    }
    return -1;
  }

  // src/rules.ts
  var DEFAULT_ROWS = 6;
  var DEFAULT_COLS = 7;
  var DEFAULT_WIN_LENGTH = 4;
  var MIN_WIN_LENGTH = 2;
  var MAX_DIMENSION = 20;
  var FIRST_DISC = "red";
  var RULES = Object.freeze({
    defaultRows: DEFAULT_ROWS,
    defaultCols: DEFAULT_COLS,
    defaultWinLength: DEFAULT_WIN_LENGTH,
    firstDisc: FIRST_DISC,
    maxDimension: MAX_DIMENSION,
    description: Object.freeze([
      "Two players, red and yellow, take turns dropping a disc into a column of the board. Red moves first.",
      "A disc falls to the lowest empty cell of its column.",
      `The standard board is ${DEFAULT_ROWS} rows by ${DEFAULT_COLS} columns, and a player needs ${DEFAULT_WIN_LENGTH} discs in a row, column or diagonal to win.`,
      `Other sizes are allowed: rows and columns from 1 to ${MAX_DIMENSION}, and a win length of at least ${MIN_WIN_LENGTH} that is no longer than the larger of rows and columns.`,
      "If the board is full and nobody has a line, the game is a draw.",
      "A full column cannot be chosen, and no moves are accepted after the game is over.",
      "When a line is longer than the win length, or a move makes several lines, the reported winningCells are the first line found when scanning rows, then columns, then down-right diagonals, then down-left diagonals."
    ])
  });

  // src/version.ts
  var RULES_VERSION = "0.1.0";

  // src/game.ts
  function isInt(value) {
    return typeof value === "number" && Number.isInteger(value);
  }
  function configProblem(rows, cols, winLength) {
    if (!isInt(rows) || rows < 1 || rows > MAX_DIMENSION) return `rows must be an integer from 1 to ${MAX_DIMENSION}`;
    if (!isInt(cols) || cols < 1 || cols > MAX_DIMENSION) return `cols must be an integer from 1 to ${MAX_DIMENSION}`;
    if (!isInt(winLength) || winLength < MIN_WIN_LENGTH || winLength > Math.max(rows, cols)) {
      return `winLength must be an integer from ${MIN_WIN_LENGTH} up to the larger of rows and cols (${Math.max(rows, cols)})`;
    }
    return null;
  }
  function initialState(config) {
    var _a, _b, _c;
    const rows = (_a = config == null ? void 0 : config.rows) != null ? _a : DEFAULT_ROWS;
    const cols = (_b = config == null ? void 0 : config.cols) != null ? _b : DEFAULT_COLS;
    const winLength = (_c = config == null ? void 0 : config.winLength) != null ? _c : DEFAULT_WIN_LENGTH;
    const problem = configProblem(rows, cols, winLength);
    if (problem) throw new RangeError(problem);
    return { rows, cols, winLength, board: new Array(rows * cols).fill(null), turn: FIRST_DISC };
  }
  function otherDisc(disc) {
    return disc === "red" ? "yellow" : "red";
  }
  function isC4State(value) {
    if (typeof value !== "object" || value === null) return false;
    const v = value;
    if (v.turn !== "red" && v.turn !== "yellow") return false;
    if (configProblem(v.rows, v.cols, v.winLength) !== null) return false;
    if (!Array.isArray(v.board) || v.board.length !== v.rows * v.cols) return false;
    return v.board.every((c) => c === null || c === "red" || c === "yellow");
  }
  function lineDisc(board, start, step, length) {
    const first = board[start];
    if (!first) return null;
    for (let k = 1; k < length; k++) {
      if (board[start + k * step] !== first) return null;
    }
    return first;
  }
  function lineCells(start, step, length) {
    const cells = [];
    for (let k = 0; k < length; k++) cells.push(start + k * step);
    return cells;
  }
  function status(state) {
    const { rows, cols, winLength: n, board } = state;
    const found = (start, step) => {
      const winner = lineDisc(board, start, step, n);
      return winner ? { over: true, winner, reason: "line", winningCells: lineCells(start, step, n) } : null;
    };
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c <= cols - n; c++) {
        const hit = found(cellIndex(r, c, cols), 1);
        if (hit) return hit;
      }
    }
    for (let r = 0; r <= rows - n; r++) {
      for (let c = 0; c < cols; c++) {
        const hit = found(cellIndex(r, c, cols), cols);
        if (hit) return hit;
      }
    }
    for (let r = 0; r <= rows - n; r++) {
      for (let c = 0; c <= cols - n; c++) {
        const hit = found(cellIndex(r, c, cols), cols + 1);
        if (hit) return hit;
      }
    }
    for (let r = 0; r <= rows - n; r++) {
      for (let c = n - 1; c < cols; c++) {
        const hit = found(cellIndex(r, c, cols), cols - 1);
        if (hit) return hit;
      }
    }
    if (board.every((cell) => cell !== null)) {
      return { over: true, winner: null, reason: "draw", winningCells: null };
    }
    return { over: false };
  }
  function legalColumns(state) {
    if (status(state).over) return [];
    const columns = [];
    for (let column = 0; column < state.cols; column++) {
      if (landingRow(state, column) !== -1) columns.push(column);
    }
    return columns;
  }
  function legalMoves(state) {
    return legalColumns(state).map((column) => ({ column }));
  }
  function applyMove(state, move) {
    if (status(state).over) return { ok: false, reason: "game_over" };
    const column = move == null ? void 0 : move.column;
    if (typeof column !== "number" || !Number.isInteger(column) || column < 0 || column >= state.cols) {
      return { ok: false, reason: "bad_column" };
    }
    const row = landingRow(state, column);
    if (row === -1) return { ok: false, reason: "column_full" };
    const index = cellIndex(row, column, state.cols);
    const board = state.board.slice();
    board[index] = state.turn;
    return {
      ok: true,
      state: { rows: state.rows, cols: state.cols, winLength: state.winLength, board, turn: otherDisc(state.turn) },
      events: [{ type: "dropped", disc: state.turn, column, row, index }]
    };
  }
  function drop(state, column) {
    return applyMove(state, { column });
  }
  function buildMatchRecord(moves, config) {
    let state = initialState(config);
    for (let i = 0; i < moves.length; i++) {
      const result = applyMove(state, { column: moves[i] });
      if (!result.ok) return { ok: false, reason: result.reason, at: i };
      state = result.state;
    }
    return { ok: true, record: { moves: moves.slice(), snapshot: state, rulesVersion: RULES_VERSION } };
  }

  // src/connect4.ts
  var Connect4 = class {
    constructor(stateOrConfig) {
      if (stateOrConfig !== void 0 && typeof stateOrConfig === "object" && stateOrConfig !== null && "board" in stateOrConfig) {
        if (!isC4State(stateOrConfig)) throw new TypeError("Invalid Connect 4 state");
        this.current = copy(stateOrConfig);
      } else {
        this.current = initialState(stateOrConfig);
      }
    }
    /** Legal moves for the player to move. */
    moves() {
      return legalMoves(this.current);
    }
    /** Columns that can still take a disc. */
    columns() {
      return legalColumns(this.current);
    }
    /** Drop a disc (a { column } object or a bare column number). Returns the result and updates the game on success. */
    move(move) {
      const result = applyMove(this.current, typeof move === "number" ? { column: move } : move);
      if (result.ok) this.current = result.state;
      return result;
    }
    turn() {
      return this.current.turn;
    }
    rows() {
      return this.current.rows;
    }
    cols() {
      return this.current.cols;
    }
    winLength() {
      return this.current.winLength;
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
      if (!isC4State(state)) throw new TypeError("Invalid Connect 4 state");
      this.current = copy(state);
    }
    /** Back to an empty board of the same size and win length. */
    reset() {
      const { rows, cols, winLength } = this.current;
      this.current = initialState({ rows, cols, winLength });
    }
  };
  function copy(state) {
    return { rows: state.rows, cols: state.cols, winLength: state.winLength, board: state.board.slice(), turn: state.turn };
  }

  exports.Connect4 = Connect4;
  exports.DEFAULT_COLS = DEFAULT_COLS;
  exports.DEFAULT_ROWS = DEFAULT_ROWS;
  exports.DEFAULT_WIN_LENGTH = DEFAULT_WIN_LENGTH;
  exports.FIRST_DISC = FIRST_DISC;
  exports.MAX_DIMENSION = MAX_DIMENSION;
  exports.MIN_WIN_LENGTH = MIN_WIN_LENGTH;
  exports.RULES = RULES;
  exports.RULES_VERSION = RULES_VERSION;
  exports.applyMove = applyMove;
  exports.buildMatchRecord = buildMatchRecord;
  exports.cellIndex = cellIndex;
  exports.cellRowCol = cellRowCol;
  exports.drop = drop;
  exports.initialState = initialState;
  exports.isC4State = isC4State;
  exports.landingRow = landingRow;
  exports.legalColumns = legalColumns;
  exports.legalMoves = legalMoves;
  exports.mirrorColumn = mirrorColumn;
  exports.mirrorIndex = mirrorIndex;
  exports.otherDisc = otherDisc;
  exports.status = status;

  return exports;

})({});
//# sourceMappingURL=index.global.js.map
//# sourceMappingURL=index.global.js.map