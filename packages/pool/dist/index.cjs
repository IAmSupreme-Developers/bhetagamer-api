'use strict';

// src/version.ts
var RULES_VERSION = "0.1.0";

// src/constants.ts
var GAME_W = 1500;
var GAME_H = 825;
var DELTA = 1 / 100;
var BALL_RADIUS = 19;
var BALL_SIZE = 38;
var BORDER = 57;
var HOLE_RADIUS = 46;
var MAX_SHOT_POWER = 75;
var MAX_SHOT_TICKS = 2e4;
var RACK = [
  { id: "y1", color: "yellow", x: 1022, y: 413 },
  { id: "y2", color: "yellow", x: 1056, y: 393 },
  { id: "y3", color: "yellow", x: 1090, y: 452 },
  { id: "y4", color: "yellow", x: 1126, y: 354 },
  { id: "y5", color: "yellow", x: 1126, y: 433 },
  { id: "y6", color: "yellow", x: 1162, y: 413 },
  { id: "y7", color: "yellow", x: 1162, y: 491 },
  { id: "r1", color: "red", x: 1056, y: 433 },
  { id: "r2", color: "red", x: 1090, y: 374 },
  { id: "r3", color: "red", x: 1126, y: 393 },
  { id: "r4", color: "red", x: 1126, y: 472 },
  { id: "r5", color: "red", x: 1162, y: 335 },
  { id: "r6", color: "red", x: 1162, y: 374 },
  { id: "r7", color: "red", x: 1162, y: 452 },
  { id: "b", color: "black", x: 1090, y: 413 },
  { id: "w", color: "white", x: 413, y: 413 }
];
var CUE_INDEX = 15;
var BLACK_INDEX = 14;
var POCKETS = [
  { x: 62, y: 62 },
  { x: 750, y: 32 },
  { x: 1435, y: 62 },
  { x: 62, y: 762 },
  { x: 750, y: 794 },
  { x: 1435, y: 762 }
];

// src/state.ts
function initialState() {
  return {
    balls: RACK.map((r, index) => ({ id: r.id, index, color: r.color, x: r.x, y: r.y, inHole: false, visible: true })),
    turn: 0,
    players: [{ group: null, score: 0 }, { group: null, score: 0 }],
    ballInHand: false,
    foul: false,
    gameOver: false,
    winner: null
  };
}
function status(state) {
  let red = 0;
  let yellow = 0;
  for (const b of state.balls) {
    if (b.inHole) continue;
    if (b.color === "red") red++;
    else if (b.color === "yellow") yellow++;
  }
  return { gameOver: state.gameOver, winner: state.winner, turn: state.turn, ballInHand: state.ballInHand, remaining: { red, yellow } };
}

// src/mathx.ts
var PI = 3.141592653589793;
var TWO_PI = 6.283185307179586;
var HALF_PI = 1.5707963267948966;
function sin(x) {
  const k = Math.floor(x / TWO_PI + 0.5);
  let r = x - k * TWO_PI;
  if (r > HALF_PI) r = PI - r;
  else if (r < -HALF_PI) r = -PI - r;
  const r2 = r * r;
  let s = 1 - r2 / 272;
  s = 1 - r2 / 210 * s;
  s = 1 - r2 / 156 * s;
  s = 1 - r2 / 110 * s;
  s = 1 - r2 / 72 * s;
  s = 1 - r2 / 42 * s;
  s = 1 - r2 / 20 * s;
  s = 1 - r2 / 6 * s;
  return r * s;
}
function cos(x) {
  return sin(x + HALF_PI);
}
function atan(x) {
  const neg = x < 0;
  let a = neg ? -x : x;
  let inv = false;
  if (a > 1) {
    a = 1 / a;
    inv = true;
  }
  a = a / (1 + Math.sqrt(1 + a * a));
  a = a / (1 + Math.sqrt(1 + a * a));
  const a2 = a * a;
  let s = 1 / 31;
  s = 1 / 29 - a2 * s;
  s = 1 / 27 - a2 * s;
  s = 1 / 25 - a2 * s;
  s = 1 / 23 - a2 * s;
  s = 1 / 21 - a2 * s;
  s = 1 / 19 - a2 * s;
  s = 1 / 17 - a2 * s;
  s = 1 / 15 - a2 * s;
  s = 1 / 13 - a2 * s;
  s = 1 / 11 - a2 * s;
  s = 1 / 9 - a2 * s;
  s = 1 / 7 - a2 * s;
  s = 1 / 5 - a2 * s;
  s = 1 / 3 - a2 * s;
  s = 1 - a2 * s;
  let r = 4 * a * s;
  if (inv) r = HALF_PI - r;
  return neg ? -r : r;
}
function atan2(y, x) {
  if (x === 0 && y === 0) return 0;
  if (x > 0) return atan(y / x);
  if (x < 0) return y >= 0 ? atan(y / x) + PI : atan(y / x) - PI;
  return y > 0 ? HALF_PI : -HALF_PI;
}
function round(v, decimals) {
  let m = 1;
  for (let i = 0; i < decimals; i++) m *= 10;
  return Math.round(v * m) / m;
}

// src/physics.ts
function dist(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}
function isInPocket(pos) {
  for (let i = 0; i < POCKETS.length; i++) {
    const p = POCKETS[i];
    if (dist(pos, p) < HOLE_RADIUS + (p.x === 750 ? 6 : 0)) return true;
  }
  return false;
}
function isOutsideBorder(pos) {
  return pos.x - BALL_SIZE / 2 < BORDER || pos.x + BALL_SIZE / 2 > GAME_W - BORDER || pos.y - BALL_SIZE / 2 < BORDER || pos.y + BALL_SIZE / 2 > GAME_H - BORDER;
}
function isValidPlacement(pos, balls) {
  if (isInPocket(pos) || isOutsideBorder(pos)) return false;
  return balls.every((b) => b.isWhite || b.inHole || dist(pos, b) >= BALL_SIZE);
}
function stepBody(b) {
  if (!b.moving || b.inHole) return null;
  let x = b.x + b.vx * DELTA;
  let y = b.y + b.vy * DELTA;
  let vx = b.vx;
  let vy = b.vy;
  if (isInPocket({ x, y })) {
    b.x = x;
    b.y = y;
    b.vx = 0;
    b.vy = 0;
    b.moving = false;
    b.inHole = true;
    return "pocket";
  }
  let cushion = false;
  if (x - BALL_SIZE / 2 < BORDER) {
    vx = Math.abs(vx);
    x = BORDER + BALL_SIZE / 2;
    cushion = true;
  } else if (x + BALL_SIZE / 2 > GAME_W - BORDER) {
    vx = -Math.abs(vx);
    x = GAME_W - BORDER - BALL_SIZE / 2;
    cushion = true;
  }
  if (y - BALL_SIZE / 2 < BORDER) {
    vy = Math.abs(vy);
    y = BORDER + BALL_SIZE / 2;
    cushion = true;
  } else if (y + BALL_SIZE / 2 > GAME_H - BORDER) {
    vy = -Math.abs(vy);
    y = GAME_H - BORDER - BALL_SIZE / 2;
    cushion = true;
  }
  if (cushion) {
    vx *= 0.95;
    vy *= 0.95;
  }
  vx *= 0.98;
  vy *= 0.98;
  b.x = x;
  b.y = y;
  b.vx = vx;
  b.vy = vy;
  if (Math.abs(vx) < 1 && Math.abs(vy) < 1) {
    b.vx = 0;
    b.vy = 0;
    b.moving = false;
  }
  return null;
}
function collide(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const d = Math.sqrt(dx * dx + dy * dy);
  if (d >= BALL_SIZE) return false;
  const ux = d === 0 ? 1 : dx / d;
  const uy = d === 0 ? 0 : dy / d;
  const power = (Math.abs(a.vx) + Math.abs(a.vy) + Math.abs(b.vx) + Math.abs(b.vy)) * 482e-5;
  b.vx = (b.vx + 90 * -ux * power) * 0.97;
  b.vy = (b.vy + 90 * -uy * power) * 0.97;
  a.vx = (a.vx + 90 * ux * power) * 0.97;
  a.vy = (a.vy + 90 * uy * power) * 0.97;
  return true;
}

// src/rules.ts
function newTurnState() {
  return { firstHitColor: null, pocketedColors: [], foul: false, scored: false, won: false };
}
function recordFirstHit(turn, player, hitColor) {
  if (turn.firstHitColor !== null) return;
  turn.firstHitColor = hitColor;
  if (hitColor === "black") {
    if (!player.color || player.matchScore < 7) turn.foul = true;
    return;
  }
  if (player.color && hitColor !== player.color) turn.foul = true;
}
function handlePocket(turn, cur, other, pocketed) {
  turn.pocketedColors.push(pocketed);
  if (pocketed === "white") {
    turn.foul = true;
    return;
  }
  if (pocketed === "black") {
    turn.won = true;
    if (!cur.color || cur.matchScore < 7) turn.foul = true;
    return;
  }
  if (!cur.color) {
    cur.color = pocketed;
    other.color = pocketed === "red" ? "yellow" : "red";
  }
  if (pocketed === cur.color) {
    cur.matchScore++;
    turn.scored = true;
    return;
  }
  other.matchScore++;
  turn.foul = true;
}
function resolveTurn(turn, currentTurn) {
  if (turn.firstHitColor === null) turn.foul = true;
  if (turn.won) {
    const winner = turn.foul ? (currentTurn + 1) % 2 : currentTurn;
    return { switchTurn: false, gameWon: true, winner, foul: turn.foul };
  }
  return { switchTurn: turn.foul || !turn.scored, gameWon: false, winner: null, foul: turn.foul };
}

// src/shot.ts
var isNum = (v) => typeof v === "number" && Number.isFinite(v);
function checkShot(shot) {
  const s = typeof shot === "object" && shot !== null ? shot : {};
  if (!isNum(s.power) || s.power <= 0) return { ok: false, reason: "bad_power" };
  if (!isNum(s.rotation)) return { ok: false, reason: "bad_rotation" };
  return { ok: true, power: Math.min(s.power, MAX_SHOT_POWER), rotation: s.rotation };
}
function canPlaceCue(state, pos) {
  if (!state.ballInHand || !isNum(pos == null ? void 0 : pos.x) || !isNum(pos == null ? void 0 : pos.y)) return false;
  return isValidPlacement(pos, state.balls.map((b) => ({ x: b.x, y: b.y, inHole: b.inHole, isWhite: b.index === CUE_INDEX })));
}
function simulateShot(state, shot, opts) {
  if (state.gameOver) return { ok: false, reason: "game_over" };
  const checked = checkShot(shot);
  if (!checked.ok) return { ok: false, reason: checked.reason };
  const sims = state.balls.map((b) => ({
    index: b.index,
    color: b.color,
    x: b.x,
    y: b.y,
    vx: 0,
    vy: 0,
    moving: false,
    inHole: b.inHole
  }));
  let placed = false;
  if (shot.cue && canPlaceCue(state, shot.cue)) {
    const w2 = sims[CUE_INDEX];
    w2.x = shot.cue.x;
    w2.y = shot.cue.y;
    w2.inHole = false;
    placed = true;
  }
  const turn = state.turn;
  const players = [
    { color: state.players[0].group, matchScore: state.players[0].score },
    { color: state.players[1].group, matchScore: state.players[1].score }
  ];
  const cur = players[turn];
  const opp = players[turn === 0 ? 1 : 0];
  const ts = newTurnState();
  const events = [];
  const w = sims[CUE_INDEX];
  w.vx = 100 * cos(checked.rotation) * checked.power;
  w.vy = 100 * sin(checked.rotation) * checked.power;
  w.moving = true;
  w.inHole = false;
  const every = (opts == null ? void 0 : opts.recordEvery) && opts.recordEvery > 0 ? Math.floor(opts.recordEvery) : 0;
  const trajectory = every ? [frame(sims, 0)] : void 0;
  let steps = 0;
  let moving = true;
  while (moving && steps < MAX_SHOT_TICKS) {
    steps++;
    for (let i = 0; i < sims.length; i++) {
      for (let j = i + 1; j < sims.length; j++) {
        const a = sims[i], b = sims[j];
        if (a.inHole || b.inHole || !a.moving && !b.moving) continue;
        if (collide(a, b)) {
          a.moving = true;
          b.moving = true;
          if (ts.firstHitColor === null) {
            const hit = a.color === "white" ? b.color : a.color;
            recordFirstHit(ts, cur, hit);
            events.push({ type: "first_hit", color: hit });
          }
        }
      }
    }
    let pocketed;
    for (let i = 0; i < sims.length; i++) {
      const b = sims[i];
      if (stepBody(b) === "pocket") {
        const before = cur.color;
        handlePocket(ts, cur, opp, b.color);
        events.push({ type: "pot", id: state.balls[i].id, index: i, color: b.color });
        if (before === null && cur.color !== null) events.push({ type: "group_assigned", player: turn, group: cur.color });
        (pocketed != null ? pocketed : pocketed = []).push(i);
      }
    }
    moving = false;
    for (let i = 0; i < sims.length; i++) if (sims[i].moving) {
      moving = true;
      break;
    }
    if (trajectory && (pocketed && pocketed.length || steps % every === 0)) trajectory.push(frame(sims, steps, pocketed));
  }
  if (trajectory) trajectory.push(frame(sims, steps));
  const r = resolveTurn(ts, turn);
  const outcome = { foul: r.foul, gameWon: r.gameWon, winner: r.winner, switchTurn: r.switchTurn };
  if (outcome.foul) events.push({ type: "foul" });
  if (outcome.gameWon && outcome.winner !== null) events.push({ type: "game_over", winner: outcome.winner });
  const balls = sims.map((s, i) => ({
    id: state.balls[i].id,
    index: i,
    color: s.color,
    x: s.x,
    y: s.y,
    inHole: s.inHole,
    visible: !s.inHole
  }));
  const next = {
    balls,
    turn: outcome.switchTurn ? turn === 0 ? 1 : 0 : turn,
    players: [{ group: players[0].color, score: players[0].matchScore }, { group: players[1].color, score: players[1].matchScore }],
    // The server has always given the next player ball in hand after any foul (the engine models no other placement rule).
    ballInHand: outcome.foul,
    foul: outcome.foul,
    gameOver: outcome.gameWon,
    winner: outcome.gameWon ? outcome.winner : null
  };
  const res = { ok: true, state: next, outcome, events, placed, steps };
  if (trajectory) res.trajectory = trajectory;
  return res;
}
function frame(sims, tick, pocketed) {
  const f = { t: tick * DELTA, balls: sims.map((s) => ({ index: s.index, x: s.x, y: s.y })) };
  if (pocketed && pocketed.length) f.pocketed = pocketed;
  return f;
}

// src/config.ts
var DEFAULT_CONFIG = {
  afkWarnMs: 6e4,
  afkTimeoutMs: 9e4,
  maxAutoShots: 0
};
var CONFIG_BOUNDS = {
  afkTimeoutMs: [5e3, 6e5],
  maxAutoShots: [0, 10],
  warnMarginMs: 1e3
};
var isNum2 = (v) => typeof v === "number" && Number.isFinite(v);
var isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
var clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
function resolvePoolConfig(gameRules, shared) {
  const d = DEFAULT_CONFIG;
  const rules = isObj(gameRules) ? gameRules : {};
  const afk = isObj(rules.afk) ? rules.afk : {};
  const B = CONFIG_BOUNDS;
  const maxAutoShots = isNum2(rules.maxAutoShots) ? clamp(Math.round(rules.maxAutoShots), B.maxAutoShots[0], B.maxAutoShots[1]) : d.maxAutoShots;
  const sharedOk = !!shared && isNum2(shared.timeoutMs) && isNum2(shared.warnMs) && shared.timeoutMs > 0;
  const baseTimeout = sharedOk ? clamp(Math.round(shared.timeoutMs), B.afkTimeoutMs[0], B.afkTimeoutMs[1]) : d.afkTimeoutMs;
  const baseRatio = sharedOk ? clamp(shared.warnMs / shared.timeoutMs, 0.05, 0.95) : d.afkWarnMs / d.afkTimeoutMs;
  const askedTimeout = isNum2(afk.timeoutMs) ? afk.timeoutMs : rules.afkTimeoutMs;
  const askedWarn = isNum2(afk.warnMs) ? afk.warnMs : rules.afkWarnMs;
  const afkTimeoutMs = isNum2(askedTimeout) ? clamp(Math.round(askedTimeout), B.afkTimeoutMs[0], B.afkTimeoutMs[1]) : baseTimeout;
  const hi = afkTimeoutMs - B.warnMarginMs;
  const afkWarnMs = isNum2(askedWarn) ? clamp(Math.round(askedWarn), B.warnMarginMs, hi) : clamp(Math.round(afkTimeoutMs * baseRatio), B.warnMarginMs, hi);
  return { afkWarnMs, afkTimeoutMs, maxAutoShots };
}

// src/autoshot.ts
var AUTO_SHOT_POWER = 25;
function autoShot(state) {
  let cue;
  let cx = state.balls[CUE_INDEX].x;
  let cy = state.balls[CUE_INDEX].y;
  if (state.ballInHand) {
    const spot = firstFreeSpot(state);
    if (spot) {
      cue = spot;
      cx = spot.x;
      cy = spot.y;
    }
  }
  const me = state.players[state.turn];
  const cleared = me.score >= 7;
  let best = -1;
  let bestD = Infinity;
  for (const b of state.balls) {
    if (b.inHole || b.index === CUE_INDEX) continue;
    const legal = cleared && me.group !== null ? b.color === "black" : me.group === null ? b.color !== "black" : b.color === me.group;
    if (!legal) continue;
    const d = dist({ x: cx, y: cy }, b);
    if (d < bestD) {
      bestD = d;
      best = b.index;
    }
  }
  if (best === -1) {
    for (const b of state.balls) {
      if (b.inHole || b.index === CUE_INDEX) continue;
      const d = dist({ x: cx, y: cy }, b);
      if (d < bestD) {
        bestD = d;
        best = b.index;
      }
    }
  }
  const t = state.balls[best === -1 ? 0 : best];
  const shot = { power: AUTO_SHOT_POWER, rotation: atan2(t.y - cy, t.x - cx) };
  if (cue) shot.cue = cue;
  return shot;
}
function firstFreeSpot(state) {
  const home = { x: state.balls[CUE_INDEX].x, y: state.balls[CUE_INDEX].y };
  const start = { x: 413, y: 413 };
  if (canPlaceCue(state, start)) return start;
  for (let y = 150; y <= 675; y += BALL_SIZE) {
    for (let x = 150; x <= 700; x += BALL_SIZE) {
      const p = { x, y };
      if (canPlaceCue(state, p)) return p;
    }
  }
  return canPlaceCue(state, home) ? home : null;
}

// src/record.ts
var isNum3 = (v) => typeof v === "number" && Number.isFinite(v);
var isPlayer = (v) => v === 0 || v === 1;
function boardOf(balls) {
  return balls.map((b) => [round(b.x, 2), round(b.y, 2), b.inHole ? 1 : 0]);
}
function buildMatchRecord(setup, moves, opts) {
  const config = resolvePoolConfig(setup == null ? void 0 : setup.config);
  let state = initialState();
  let result = null;
  const kept = [];
  const shots = [];
  for (let i = 0; i < moves.length; i++) {
    const a = moves[i];
    if (typeof a !== "object" || a === null) return { ok: false, reason: "bad_action", at: i };
    if (result) return { ok: false, reason: "game_over", at: i };
    if (a.type === "shot" && isPlayer(a.player) && isNum3(a.power) && isNum3(a.rotation)) {
      if (a.player !== state.turn) return { ok: false, reason: "not_your_turn", at: i };
      const cue = a.cue && isNum3(a.cue.x) && isNum3(a.cue.y) ? { x: a.cue.x, y: a.cue.y } : void 0;
      const r = simulateShot(state, { power: a.power, rotation: a.rotation, ...cue ? { cue } : {} });
      if (!r.ok) return { ok: false, reason: r.reason === "game_over" ? "game_over" : "invalid_move", at: i };
      state = r.state;
      const first = r.events.find((e) => e.type === "first_hit");
      const s = {
        player: a.player,
        firstHit: first && first.type === "first_hit" ? first.color : null,
        potted: r.events.filter((e) => e.type === "pot").map((e) => e.type === "pot" ? e.id : ""),
        foul: r.outcome.foul,
        ...a.auto ? { auto: true } : {},
        ...(opts == null ? void 0 : opts.boards) ? { after: boardOf(state.balls) } : {}
      };
      shots.push(s);
      kept.push({ type: "shot", player: a.player, power: a.power, rotation: a.rotation, ...cue ? { cue } : {}, ...a.auto ? { auto: true } : {} });
      if (state.gameOver) result = { winner: state.winner, reason: "victory" };
    } else if (a.type === "afk") {
      result = { winner: state.turn === 0 ? 1 : 0, reason: "afk_timeout" };
      kept.push({ type: "afk" });
    } else if (a.type === "resign" && isPlayer(a.player)) {
      result = { winner: a.player === 0 ? 1 : 0, reason: "resignation" };
      kept.push({ type: "resign", player: a.player });
    } else if (a.type === "leave" && isPlayer(a.player)) {
      result = { winner: a.player === 0 ? 1 : 0, reason: "disconnect" };
      kept.push({ type: "leave", player: a.player });
    } else {
      return { ok: false, reason: "bad_action", at: i };
    }
  }
  return { ok: true, record: { setup: { config }, moves: kept, snapshot: { state, shots, result }, rulesVersion: RULES_VERSION } };
}
function verifyMatchRecord(record) {
  if (!record || !Array.isArray(record.moves) || !record.snapshot || !Array.isArray(record.snapshot.shots)) return { ok: false, reason: "mismatch" };
  const boards = record.snapshot.shots.some((s) => s.after !== void 0);
  const r = buildMatchRecord({ config: record.setup && record.setup.config }, record.moves, { boards });
  if (!r.ok) return { ok: false, reason: r.reason, at: r.at };
  return JSON.stringify(r.record.snapshot) === JSON.stringify(record.snapshot) ? { ok: true } : { ok: false, reason: "mismatch" };
}

exports.AUTO_SHOT_POWER = AUTO_SHOT_POWER;
exports.BALL_RADIUS = BALL_RADIUS;
exports.BALL_SIZE = BALL_SIZE;
exports.BLACK_INDEX = BLACK_INDEX;
exports.BORDER = BORDER;
exports.CONFIG_BOUNDS = CONFIG_BOUNDS;
exports.CUE_INDEX = CUE_INDEX;
exports.DEFAULT_CONFIG = DEFAULT_CONFIG;
exports.DELTA = DELTA;
exports.GAME_H = GAME_H;
exports.GAME_W = GAME_W;
exports.HOLE_RADIUS = HOLE_RADIUS;
exports.MAX_SHOT_POWER = MAX_SHOT_POWER;
exports.MAX_SHOT_TICKS = MAX_SHOT_TICKS;
exports.POCKETS = POCKETS;
exports.RACK = RACK;
exports.RULES_VERSION = RULES_VERSION;
exports.atan2 = atan2;
exports.autoShot = autoShot;
exports.buildMatchRecord = buildMatchRecord;
exports.canPlaceCue = canPlaceCue;
exports.checkShot = checkShot;
exports.cos = cos;
exports.dist = dist;
exports.initialState = initialState;
exports.isInPocket = isInPocket;
exports.isOutsideBorder = isOutsideBorder;
exports.isValidPlacement = isValidPlacement;
exports.resolvePoolConfig = resolvePoolConfig;
exports.simulateShot = simulateShot;
exports.sin = sin;
exports.status = status;
exports.verifyMatchRecord = verifyMatchRecord;
//# sourceMappingURL=index.cjs.map
//# sourceMappingURL=index.cjs.map