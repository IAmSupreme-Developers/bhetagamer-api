'use strict';

var chess_js = require('chess.js');

// src/config.ts
var DEFAULT_CONFIG = {
  initialMs: 6e5,
  incrementMs: 0,
  afkWarnMs: 6e4,
  afkTimeoutMs: 9e4,
  maxAutoMoves: 0,
  repetition: true
};
var CONFIG_BOUNDS = {
  initialMs: [1e4, 108e5],
  incrementMs: [0, 3e5],
  afkTimeoutMs: [5e3, 6e5],
  maxAutoMoves: [0, 10],
  /** The warning needs room on both sides: at least this long after the turn starts and before the timeout. */
  warnMarginMs: 1e3
};
var isNum = (v) => typeof v === "number" && Number.isFinite(v);
var isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
var clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
function resolveChessConfig(gameRules, shared) {
  const d = DEFAULT_CONFIG;
  const rules = isObj(gameRules) ? gameRules : {};
  const afk = isObj(rules.afk) ? rules.afk : {};
  const B = CONFIG_BOUNDS;
  const initialMs = isNum(rules.initialMs) ? clamp(Math.round(rules.initialMs), B.initialMs[0], B.initialMs[1]) : d.initialMs;
  const incrementMs = isNum(rules.incrementMs) ? clamp(Math.round(rules.incrementMs), B.incrementMs[0], B.incrementMs[1]) : d.incrementMs;
  const maxAutoMoves = isNum(rules.maxAutoMoves) ? clamp(Math.round(rules.maxAutoMoves), B.maxAutoMoves[0], B.maxAutoMoves[1]) : d.maxAutoMoves;
  const repetition = typeof rules.repetition === "boolean" ? rules.repetition : d.repetition;
  const sharedOk = !!shared && isNum(shared.timeoutMs) && isNum(shared.warnMs) && shared.timeoutMs > 0;
  const baseTimeout = sharedOk ? clamp(Math.round(shared.timeoutMs), B.afkTimeoutMs[0], B.afkTimeoutMs[1]) : d.afkTimeoutMs;
  const baseRatio = sharedOk ? clamp(shared.warnMs / shared.timeoutMs, 0.05, 0.95) : d.afkWarnMs / d.afkTimeoutMs;
  const askedTimeout = isNum(afk.timeoutMs) ? afk.timeoutMs : rules.afkTimeoutMs;
  const askedWarn = isNum(afk.warnMs) ? afk.warnMs : rules.afkWarnMs;
  const afkTimeoutMs = isNum(askedTimeout) ? clamp(Math.round(askedTimeout), B.afkTimeoutMs[0], B.afkTimeoutMs[1]) : baseTimeout;
  const hi = afkTimeoutMs - B.warnMarginMs;
  const afkWarnMs = isNum(askedWarn) ? clamp(Math.round(askedWarn), B.warnMarginMs, hi) : clamp(Math.round(afkTimeoutMs * baseRatio), B.warnMarginMs, hi);
  return { initialMs, incrementMs, afkWarnMs, afkTimeoutMs, maxAutoMoves, repetition };
}
var START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
var colorOf = (turn) => turn === "w" ? "white" : "black";
var other = (c) => c === "white" ? "black" : "white";
function replay(moves) {
  const g = new chess_js.Chess();
  for (const m of moves) {
    try {
      if (!g.move(m)) return null;
    } catch {
      return null;
    }
  }
  return g;
}
function toMove(m) {
  const out = { from: m.from, to: m.to, san: m.san, piece: m.piece, color: m.color, flags: m.flags, lan: m.lan, before: m.before, after: m.after };
  if (m.captured) out.captured = m.captured;
  if (m.promotion) out.promotion = m.promotion;
  return out;
}
function boardResult(g, mover, repetition = false) {
  if (g.isCheckmate()) return { winner: mover, reason: "checkmate" };
  if (g.isStalemate()) return { winner: null, reason: "stalemate" };
  if (g.isDrawByFiftyMoves() || g.isInsufficientMaterial() || repetition && g.isThreefoldRepetition()) return { winner: null, reason: "draw" };
  return null;
}
function tryMove(fen, input, opts = {}) {
  let g;
  let moves = [];
  try {
    if (opts.repetition && opts.earlier) {
      const rebuilt = replay(opts.earlier);
      if (!rebuilt || rebuilt.fen() !== new chess_js.Chess(fen).fen()) return { ok: false, reason: "bad_fen" };
      g = rebuilt;
      moves = [...opts.earlier];
    } else {
      g = new chess_js.Chess(fen);
      if (opts.earlier) moves = [...opts.earlier];
    }
  } catch {
    return { ok: false, reason: "bad_fen" };
  }
  const mover = colorOf(g.turn());
  if (g.isGameOver()) return { ok: false, reason: "game_over" };
  let m;
  try {
    m = g.move(input);
  } catch {
    return { ok: false, reason: "invalid_move" };
  }
  if (!m || m.san === "--" || m.flags === "-") return { ok: false, reason: "invalid_move" };
  moves.push(m.san);
  const result = boardResult(g, mover, !!(opts.repetition && opts.earlier));
  return {
    ok: true,
    move: toMove(m),
    fen: g.fen(),
    moves,
    isCheck: g.isCheck(),
    isCheckmate: g.isCheckmate(),
    isStalemate: g.isStalemate(),
    isDraw: g.isDraw() || (result == null ? void 0 : result.reason) === "draw",
    result
  };
}
function legalMoves(fen, from) {
  let g;
  try {
    g = new chess_js.Chess(fen);
  } catch {
    return [];
  }
  const list = g.moves({ verbose: true });
  return list.filter((m) => !from || m.from === from).map((m) => toMove(m));
}
function autoMove(fen, ply) {
  const sans = legalMoves(fen).map((m) => m.san).sort();
  if (sans.length === 0) return null;
  const x = (Math.imul((ply | 0) + 1, 2654435761) >>> 0) % sans.length;
  return sans[x];
}
function flipSquare(square) {
  const f = square.charCodeAt(0) - 97, r = parseInt(square.slice(1), 10) - 1;
  if (!(f >= 0 && f < 8 && r >= 0 && r < 8) || square.length !== 2) return square;
  return String.fromCharCode(97 + (7 - f)) + String(8 - r);
}

// src/clock.ts
function startClocks(config) {
  return { white: config.initialMs, black: config.initialMs };
}
function afterMove(clocks, mover, elapsedMs, config) {
  const left = Math.max(0, clocks[mover] - Math.max(0, elapsedMs));
  if (left <= 0) return { clocks: { ...clocks, [mover]: 0 }, flagged: true };
  return { clocks: { ...clocks, [mover]: left + config.incrementMs }, flagged: false };
}

// src/version.ts
var RULES_VERSION = "0.3.0";

// src/record.ts
var isNum2 = (v) => typeof v === "number" && Number.isFinite(v);
var isColor = (v) => v === "white" || v === "black";
function buildMatchRecord(setup, moves) {
  const config = resolveChessConfig(setup == null ? void 0 : setup.config);
  const g = new chess_js.Chess();
  let clocks = startClocks(config);
  let result = null;
  const kept = [];
  const sans = [];
  for (let i = 0; i < moves.length; i++) {
    const a = moves[i];
    if (typeof a !== "object" || a === null) return { ok: false, reason: "bad_action", at: i };
    if (result) return { ok: false, reason: "game_over", at: i };
    const mover = colorOf(g.turn());
    if (a.type === "move" && isNum2(a.elapsedMs) && a.move !== void 0 && a.move !== null) {
      let m;
      try {
        m = g.move(a.move);
      } catch {
        return { ok: false, reason: "invalid_move", at: i };
      }
      if (!m || m.san === "--" || m.flags === "-") return { ok: false, reason: "invalid_move", at: i };
      sans.push(m.san);
      const t = afterMove(clocks, mover, a.elapsedMs, config);
      clocks = t.clocks;
      if (t.flagged) result = { winner: other(mover), reason: "timeout" };
      else result = boardResult(g, mover, config.repetition);
      kept.push({ type: "move", move: m.san, elapsedMs: Math.max(0, a.elapsedMs), ...a.auto ? { auto: true } : {} });
    } else if (a.type === "timeout") {
      clocks = { ...clocks, [mover]: 0 };
      result = { winner: other(mover), reason: "timeout" };
      kept.push({ type: "timeout" });
    } else if (a.type === "afk") {
      result = { winner: other(mover), reason: "afk_timeout" };
      kept.push({ type: "afk" });
    } else if (a.type === "resign" && isColor(a.color)) {
      result = { winner: other(a.color), reason: "resignation" };
      kept.push({ type: "resign", color: a.color });
    } else if (a.type === "draw") {
      result = { winner: null, reason: "draw by agreement" };
      kept.push({ type: "draw" });
    } else if (a.type === "leave" && isColor(a.color)) {
      result = { winner: other(a.color), reason: "disconnect" };
      kept.push({ type: "leave", color: a.color });
    } else {
      return { ok: false, reason: "bad_action", at: i };
    }
  }
  return {
    ok: true,
    record: { setup: { config }, moves: kept, snapshot: { fen: g.fen(), pgn: g.pgn(), moves: sans, clocks, result }, rulesVersion: RULES_VERSION }
  };
}
var CP_CLAMP = 1e3;
var isNum3 = (v) => typeof v === "number" && Number.isFinite(v);
var clamp2 = (n, lo, hi) => n < lo ? lo : n > hi ? hi : n;
function toCp(e) {
  if (!e || typeof e !== "object") return null;
  if (isNum3(e.mate) && e.mate !== 0) return e.mate > 0 ? CP_CLAMP : -CP_CLAMP;
  if (isNum3(e.cp)) return clamp2(e.cp, -CP_CLAMP, CP_CLAMP);
  return null;
}
function winChance(cp) {
  const c = clamp2(cp, -CP_CLAMP, CP_CLAMP);
  return 50 + 50 * (2 / (1 + Math.exp(-368208e-8 * c)) - 1);
}
function moveAccuracy(lossPct) {
  return clamp2(103.1668 * Math.exp(-0.04354 * lossPct) - 3.1669, 0, 100);
}
function labelFor(lossPct) {
  if (lossPct <= 0.3) return "best";
  if (lossPct <= 2) return "excellent";
  if (lossPct <= 5) return "good";
  if (lossPct <= 10) return "inaccuracy";
  if (lossPct <= 20) return "mistake";
  return "blunder";
}
function gradeFromAccuracy(accuracy) {
  return accuracy < 50 ? 1 : accuracy < 65 ? 2 : accuracy < 78 ? 3 : accuracy < 90 ? 4 : 5;
}
function performanceFromAcpl(acpl) {
  return Math.round(clamp2(3100 * Math.exp(-0.01 * acpl), 100, 3e3));
}
var stripMark = (san) => san.replace(/[+#?!]+$/g, "");
function analysisPositions(moves) {
  const g = new chess_js.Chess();
  const out = [];
  for (let i = 0; i <= moves.length; i++) {
    out.push(positionOf(g, i));
    if (i === moves.length) break;
    try {
      if (!g.move(moves[i])) return null;
    } catch {
      return null;
    }
  }
  return out;
}
function positionOf(g, ply) {
  const p = { fen: g.fen(), ply };
  if (g.isCheckmate()) p.terminal = { cp: g.turn() === "w" ? -CP_CLAMP : CP_CLAMP };
  else if (g.isStalemate() || g.isInsufficientMaterial() || g.isDrawByFiftyMoves()) p.terminal = { cp: 0 };
  return p;
}
var emptyCounts = () => ({ best: 0, excellent: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0 });
function rateGame(moves, evals, extra = {}) {
  var _a, _b;
  if (!Array.isArray(moves) || moves.some((m) => typeof m !== "string")) return { ok: false, reason: "bad_moves" };
  if (!Array.isArray(evals) || evals.length !== moves.length + 1) return { ok: false, reason: "bad_evals" };
  const cps = [];
  for (let i = 0; i < evals.length; i++) {
    const c = toCp(evals[i]);
    if (c === null) return { ok: false, reason: "bad_evals", at: i };
    cps.push(c);
  }
  const g = new chess_js.Chess();
  const rated = [];
  for (let i = 0; i < moves.length; i++) {
    const color = g.turn() === "w" ? "white" : "black";
    let played;
    try {
      played = g.move(moves[i]);
    } catch {
      return { ok: false, reason: "illegal_move", at: i };
    }
    if (!played) return { ok: false, reason: "illegal_move", at: i };
    const sign = color === "white" ? 1 : -1;
    const lossCp = Math.max(0, sign * (cps[i] - cps[i + 1]));
    const winBefore = winChance(sign * cps[i]);
    const winAfter = winChance(sign * cps[i + 1]);
    const lossPct = Math.max(0, winBefore - winAfter);
    const best = evals[i].best;
    const isBest = typeof best === "string" && stripMark(best) === stripMark(played.san);
    const m = {
      ply: i,
      color,
      san: played.san,
      evalBefore: cps[i],
      evalAfter: cps[i + 1],
      lossCp,
      winBefore,
      winAfter,
      lossPct,
      label: isBest ? "best" : labelFor(lossPct),
      accuracy: isBest ? 100 : moveAccuracy(lossPct)
    };
    if (typeof best === "string") m.best = best;
    rated.push(m);
  }
  const report = {
    moves: rated,
    white: playerReport("white", rated, (_a = extra.avgMoveMs) == null ? void 0 : _a.white),
    black: playerReport("black", rated, (_b = extra.avgMoveMs) == null ? void 0 : _b.black),
    plies: moves.length
  };
  if (extra.result !== void 0) report.result = extra.result;
  let swing;
  for (const m of rated) {
    const s = Math.abs(m.evalAfter - m.evalBefore);
    if (s > 0 && (!swing || s > swing.swingCp)) swing = { ply: m.ply, san: m.san, swingCp: s };
  }
  if (swing) report.biggestSwing = swing;
  return { ok: true, report };
}
function playerReport(color, all, avgMoveMs) {
  const mine = all.filter((m) => m.color === color);
  const counts = emptyCounts();
  let loss = 0, acc = 0;
  let worst;
  for (const m of mine) {
    counts[m.label]++;
    loss += m.lossCp;
    acc += m.accuracy;
    if (m.lossPct > 0 && (!worst || m.lossPct > worst.lossPct)) worst = { ply: m.ply, san: m.san, lossPct: m.lossPct };
  }
  const n = mine.length;
  const acpl = n ? loss / n : 0;
  const accuracy = n ? acc / n : 100;
  const r = { color, moves: n, acpl, accuracy, counts, grade: gradeFromAccuracy(accuracy), performanceRating: performanceFromAcpl(acpl) };
  if (worst) r.worst = worst;
  if (avgMoveMs !== void 0) r.avgMoveMs = avgMoveMs;
  return r;
}
function rateMatchRecord(record, evals) {
  const times = { white: [], black: [] };
  let turn = "white";
  for (const a of record.moves) {
    if (a.type !== "move") continue;
    times[turn].push(a.elapsedMs);
    turn = turn === "white" ? "black" : "white";
  }
  const mean = (l) => l.length ? Math.round(l.reduce((s, v) => s + v, 0) / l.length) : void 0;
  const avgMoveMs = {};
  const w = mean(times.white), b = mean(times.black);
  if (w !== void 0) avgMoveMs.white = w;
  if (b !== void 0) avgMoveMs.black = b;
  return rateGame(record.snapshot.moves, evals, { result: record.snapshot.result, avgMoveMs });
}

exports.CONFIG_BOUNDS = CONFIG_BOUNDS;
exports.CP_CLAMP = CP_CLAMP;
exports.DEFAULT_CONFIG = DEFAULT_CONFIG;
exports.RULES_VERSION = RULES_VERSION;
exports.START_FEN = START_FEN;
exports.afterMove = afterMove;
exports.analysisPositions = analysisPositions;
exports.autoMove = autoMove;
exports.boardResult = boardResult;
exports.buildMatchRecord = buildMatchRecord;
exports.colorOf = colorOf;
exports.flipSquare = flipSquare;
exports.gradeFromAccuracy = gradeFromAccuracy;
exports.labelFor = labelFor;
exports.legalMoves = legalMoves;
exports.moveAccuracy = moveAccuracy;
exports.other = other;
exports.performanceFromAcpl = performanceFromAcpl;
exports.rateGame = rateGame;
exports.rateMatchRecord = rateMatchRecord;
exports.replay = replay;
exports.resolveChessConfig = resolveChessConfig;
exports.startClocks = startClocks;
exports.toCp = toCp;
exports.tryMove = tryMove;
exports.winChance = winChance;
//# sourceMappingURL=index.cjs.map
//# sourceMappingURL=index.cjs.map