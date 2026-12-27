var BetaGamerCheckers = (function (exports) {
  'use strict';

  // src/rules.ts
  var BOARD_SIZE = 8;
  var SQUARES = 64;
  var FIRST_PLAYER = "red";
  var PIECES_PER_SIDE = 12;
  var NO_PROGRESS_PLIES = 80;
  var RULES = Object.freeze({
    boardSize: BOARD_SIZE,
    firstPlayer: FIRST_PLAYER,
    piecesPerSide: PIECES_PER_SIDE,
    noProgressPlies: NO_PROGRESS_PLIES,
    description: Object.freeze([
      "Two players, red and black, take turns. Red plays first from the bottom of the board (rows 5 to 7); black starts at the top (rows 0 to 2).",
      "The board is 8 by 8 and play is on the dark squares only: the squares where row + column is odd. Each side starts with 12 men.",
      "A man moves one step diagonally forward onto an empty square. Red moves up the board and black moves down.",
      "A king moves one step diagonally in any of the four directions. Kings do not fly.",
      "A capture jumps diagonally over one opposing piece onto the empty square just beyond it. Men capture forward only; kings capture in all four directions.",
      "Capturing is mandatory: if any piece of the side to move can capture, only capture moves are legal.",
      "A capture must keep going while the same piece can jump again. The whole chain is one move, and when a chain can go several ways, each route is a different move.",
      "Captured pieces stay on the board until the chain ends: they block landing squares and cannot be jumped twice.",
      "A man that reaches the far row becomes a king, and its move ends there.",
      "A player who has no legal move loses.",
      `If ${NO_PROGRESS_PLIES} plies pass with no capture and no man moving, the game is a draw.`,
      "A move names the piece, every square it lands on and every piece it captures. A server never trusts the captures a client sends: it matches the move against the legal moves and applies its own."
    ])
  });

  // src/board.ts
  function cellIndex(row, col) {
    return row * 8 + col;
  }
  function cellRowCol(index) {
    return { row: Math.floor(index / 8), col: index % 8 };
  }
  function isDarkSquare(index) {
    if (!Number.isInteger(index) || index < 0 || index >= SQUARES) return false;
    const { row, col } = cellRowCol(index);
    return (row + col) % 2 === 1;
  }
  function crowningRow(player) {
    return player === "red" ? 0 : 7;
  }
  function toView(index, perspective) {
    return perspective === "red" ? index : SQUARES - 1 - index;
  }
  function fromView(viewIndex, perspective) {
    return toView(viewIndex, perspective);
  }

  // src/game.ts
  var KING_DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  var RED_MAN_DIRS = [[-1, -1], [-1, 1]];
  var BLACK_MAN_DIRS = [[1, -1], [1, 1]];
  function dirsFor(piece) {
    if (piece.type === "king") return KING_DIRS;
    return piece.player === "red" ? RED_MAN_DIRS : BLACK_MAN_DIRS;
  }
  function otherPlayer(player) {
    return player === "red" ? "black" : "red";
  }
  function initialState() {
    const board = new Array(SQUARES).fill(null);
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        if ((row + col) % 2 !== 1) continue;
        if (row < 3) board[cellIndex(row, col)] = { player: "black", type: "man" };
        else if (row > 4) board[cellIndex(row, col)] = { player: "red", type: "man" };
      }
    }
    return { board, turn: FIRST_PLAYER, halfmoveClock: 0 };
  }
  function isPiece(value) {
    if (typeof value !== "object" || value === null) return false;
    const v = value;
    return (v.player === "red" || v.player === "black") && (v.type === "man" || v.type === "king");
  }
  function isCkState(value) {
    if (typeof value !== "object" || value === null) return false;
    const v = value;
    if (v.turn !== "red" && v.turn !== "black") return false;
    if (typeof v.halfmoveClock !== "number" || !Number.isInteger(v.halfmoveClock) || v.halfmoveClock < 0) return false;
    if (!Array.isArray(v.board) || v.board.length !== SQUARES) return false;
    for (let i = 0; i < SQUARES; i++) {
      const cell = v.board[i];
      if (cell === null) continue;
      if (!isPiece(cell) || !isDarkSquare(i)) return false;
    }
    return true;
  }
  function chainsFrom(board, from, piece) {
    const out = [];
    const path = [];
    const captured = [];
    const dirs = dirsFor(piece);
    const crown = crowningRow(piece.player);
    const walk = (pos) => {
      const { row, col } = cellRowCol(pos);
      let extended = false;
      for (const [dr, dc] of dirs) {
        const landRow = row + 2 * dr;
        const landCol = col + 2 * dc;
        if (landRow < 0 || landRow > 7 || landCol < 0 || landCol > 7) continue;
        const mid = cellIndex(row + dr, col + dc);
        const land = cellIndex(landRow, landCol);
        const over = board[mid];
        if (!over || over.player === piece.player || captured.indexOf(mid) !== -1) continue;
        if (board[land] !== null && land !== from) continue;
        extended = true;
        path.push(land);
        captured.push(mid);
        if (piece.type === "man" && landRow === crown) {
          out.push({ from, path: path.slice(), captures: captured.slice() });
        } else {
          walk(land);
        }
        path.pop();
        captured.pop();
      }
      if (!extended && captured.length > 0) out.push({ from, path: path.slice(), captures: captured.slice() });
    };
    walk(from);
    return out;
  }
  function generate(state) {
    const { board, turn } = state;
    const captures = [];
    for (let sq = 0; sq < SQUARES; sq++) {
      const piece = board[sq];
      if (piece && piece.player === turn) captures.push(...chainsFrom(board, sq, piece));
    }
    if (captures.length > 0) return captures;
    const quiet = [];
    for (let sq = 0; sq < SQUARES; sq++) {
      const piece = board[sq];
      if (!piece || piece.player !== turn) continue;
      const { row, col } = cellRowCol(sq);
      for (const [dr, dc] of dirsFor(piece)) {
        const r = row + dr;
        const c = col + dc;
        if (r < 0 || r > 7 || c < 0 || c > 7) continue;
        const to = cellIndex(r, c);
        if (board[to] === null) quiet.push({ from: sq, path: [to], captures: [] });
      }
    }
    return quiet;
  }
  function analyse(state) {
    const moves = generate(state);
    if (moves.length === 0) return { status: { over: true, winner: otherPlayer(state.turn), reason: "no_moves" }, moves };
    let theirs = 0;
    for (const cell of state.board) if (cell && cell.player !== state.turn) theirs++;
    if (theirs === 0) return { status: { over: true, winner: state.turn, reason: "no_pieces" }, moves: [] };
    if (state.halfmoveClock >= NO_PROGRESS_PLIES) return { status: { over: true, winner: null, reason: "no_progress" }, moves: [] };
    return { status: { over: false }, moves };
  }
  function status(state) {
    return analyse(state).status;
  }
  function legalMoves(state, from) {
    const moves = analyse(state).moves;
    return from === void 0 ? moves : moves.filter((m) => m.from === from);
  }
  function sameList(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  function isSquare(value) {
    return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < SQUARES;
  }
  function isMoveShape(move) {
    if (typeof move !== "object" || move === null) return false;
    const m = move;
    if (!isSquare(m.from)) return false;
    if (!Array.isArray(m.path) || m.path.length === 0 || !m.path.every(isSquare)) return false;
    if (m.captures !== void 0 && !(Array.isArray(m.captures) && m.captures.every(isSquare))) return false;
    return true;
  }
  function applyMove(state, move) {
    var _a;
    const { status: st, moves } = analyse(state);
    if (st.over) return { ok: false, reason: "game_over" };
    if (!isMoveShape(move)) return { ok: false, reason: "illegal_move" };
    const wanted = (_a = move.captures) != null ? _a : [];
    let match = null;
    for (const m of moves) {
      if (m.from === move.from && sameList(m.path, move.path) && sameList(m.captures, wanted)) {
        match = m;
        break;
      }
    }
    if (!match) return { ok: false, reason: "illegal_move" };
    const piece = state.board[match.from];
    const last = match.path[match.path.length - 1];
    const board = state.board.slice();
    board[match.from] = null;
    for (const sq of match.captures) board[sq] = null;
    const promoted = piece.type === "man" && cellRowCol(last).row === crowningRow(piece.player);
    board[last] = { player: piece.player, type: promoted ? "king" : piece.type };
    const events = [{ type: "moved", player: piece.player, from: match.from, to: last, path: match.path.slice() }];
    if (match.captures.length > 0) events.push({ type: "captured", player: piece.player, squares: match.captures.slice() });
    if (promoted) events.push({ type: "promoted", player: piece.player, square: last });
    const progress = match.captures.length > 0 || piece.type === "man";
    return {
      ok: true,
      state: { board, turn: otherPlayer(state.turn), halfmoveClock: progress ? 0 : state.halfmoveClock + 1 },
      events
    };
  }

  // src/wire.ts
  function toLegacyMove(move) {
    const legacy = { from: move.from, to: move.path[move.path.length - 1] };
    if (move.captures.length > 0) legacy.captures = move.captures.slice();
    return legacy;
  }
  function sameSet(a, b) {
    if (a.length !== b.length) return false;
    for (const x of a) if (b.indexOf(x) === -1) return false;
    return true;
  }
  function findLegacyMove(state, legacy) {
    if (typeof legacy !== "object" || legacy === null) return { ok: false, reason: "illegal_move" };
    const { from, to } = legacy;
    const captures = legacy.captures;
    if (typeof from !== "number" || typeof to !== "number") return { ok: false, reason: "illegal_move" };
    if (captures !== void 0 && !Array.isArray(captures)) return { ok: false, reason: "illegal_move" };
    const wanted = captures != null ? captures : [];
    const found = legalMoves(state, from).filter(
      (m) => m.path[m.path.length - 1] === to && sameSet(m.captures, wanted)
    );
    if (found.length === 0) return { ok: false, reason: "illegal_move" };
    return { ok: true, move: found[0] };
  }
  var LEGACY_REASON_TEXT = Object.freeze({
    no_moves: "No valid moves",
    no_pieces: "All pieces captured",
    no_progress: "Move limit reached"
  });

  // src/version.ts
  var RULES_VERSION = "0.1.0";

  // src/record.ts
  function hasPath(move) {
    return typeof move === "object" && move !== null && Array.isArray(move.path);
  }
  function buildMatchRecord(moves) {
    let state = initialState();
    const resolved = [];
    for (let i = 0; i < moves.length; i++) {
      const given = moves[i];
      let move;
      if (hasPath(given)) {
        move = given;
      } else {
        const found = findLegacyMove(state, given);
        if (!found.ok) return { ok: false, reason: found.reason, at: i };
        move = found.move;
      }
      const result = applyMove(state, move);
      if (!result.ok) return { ok: false, reason: result.reason, at: i };
      resolved.push({ from: move.from, path: move.path.slice(), captures: move.captures.slice() });
      state = result.state;
    }
    return { ok: true, record: { moves: resolved, snapshot: state, rulesVersion: RULES_VERSION } };
  }

  // src/checkers.ts
  var Checkers = class {
    constructor(state) {
      if (state === void 0) {
        this.current = initialState();
      } else {
        if (!isCkState(state)) throw new TypeError("Invalid checkers state");
        this.current = copy(state);
      }
    }
    /** Legal moves for the side to move; pass a square to get only that piece's moves. */
    moves(from) {
      return legalMoves(this.current, from);
    }
    /** Play a move (a CkMove). Returns the result and updates the game on success. */
    move(move) {
      const result = applyMove(this.current, move);
      if (result.ok) this.current = result.state;
      return result;
    }
    turn() {
      return this.current.turn;
    }
    board() {
      return this.current.board.map((c) => c ? { player: c.player, type: c.type } : null);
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
      if (!isCkState(state)) throw new TypeError("Invalid checkers state");
      this.current = copy(state);
    }
    reset() {
      this.current = initialState();
    }
  };
  function copy(state) {
    return {
      board: state.board.map((c) => c ? { player: c.player, type: c.type } : null),
      turn: state.turn,
      halfmoveClock: state.halfmoveClock
    };
  }

  exports.BOARD_SIZE = BOARD_SIZE;
  exports.Checkers = Checkers;
  exports.FIRST_PLAYER = FIRST_PLAYER;
  exports.LEGACY_REASON_TEXT = LEGACY_REASON_TEXT;
  exports.NO_PROGRESS_PLIES = NO_PROGRESS_PLIES;
  exports.PIECES_PER_SIDE = PIECES_PER_SIDE;
  exports.RULES = RULES;
  exports.RULES_VERSION = RULES_VERSION;
  exports.SQUARES = SQUARES;
  exports.applyMove = applyMove;
  exports.buildMatchRecord = buildMatchRecord;
  exports.cellIndex = cellIndex;
  exports.cellRowCol = cellRowCol;
  exports.crowningRow = crowningRow;
  exports.findLegacyMove = findLegacyMove;
  exports.fromView = fromView;
  exports.initialState = initialState;
  exports.isCkState = isCkState;
  exports.isDarkSquare = isDarkSquare;
  exports.legalMoves = legalMoves;
  exports.otherPlayer = otherPlayer;
  exports.status = status;
  exports.toLegacyMove = toLegacyMove;
  exports.toView = toView;

  return exports;

})({});
//# sourceMappingURL=index.global.js.map
//# sourceMappingURL=index.global.js.map