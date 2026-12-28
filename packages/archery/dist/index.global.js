var BetaGamerArchery = (function (exports) {
  'use strict';

  // src/rules.ts
  var GRAVITY = 9.81;
  var STEP = 0.01;
  var MAX_STEPS = 4e3;
  var EYE_HEIGHT = 1.6;
  var TARGET_RADIUS = 0.61;
  var MAX_YAW_DEG = 30;
  var MIN_PITCH_DEG = -10;
  var MAX_PITCH_DEG = 60;
  var RINGS = [
    { label: "X", radiusNorm: 0.06, points: 10 },
    { label: "10", radiusNorm: 0.12, points: 10 },
    { label: "9", radiusNorm: 0.2, points: 9 },
    { label: "8", radiusNorm: 0.28, points: 8 },
    { label: "7", radiusNorm: 0.38, points: 7 },
    { label: "6", radiusNorm: 0.48, points: 6 },
    { label: "5", radiusNorm: 0.58, points: 5 },
    { label: "4", radiusNorm: 0.68, points: 4 },
    { label: "3", radiusNorm: 0.78, points: 3 },
    { label: "2", radiusNorm: 0.88, points: 2 },
    { label: "1", radiusNorm: 1, points: 1 }
  ];
  var BOWS = [
    { id: "recurve", name: "Recurve", maxSpeed: 65, swayDeg: 0.12 },
    { id: "compound", name: "Compound", maxSpeed: 78, swayDeg: 0.1 },
    { id: "longbow", name: "Longbow", maxSpeed: 52, swayDeg: 0.16 }
  ];
  var ARROWS = [
    { id: "carbon", name: "Carbon", drag: 16e-4, spread: 1.15 },
    { id: "aluminium", name: "Aluminium", drag: 22e-4, spread: 1 },
    { id: "wood", name: "Wood", drag: 3e-3, spread: 0.85 }
  ];
  var DEFAULT_CONFIG = {
    ends: 6,
    minPauseMs: 2e3,
    readyTimeoutMs: 1e4,
    shotClockMs: 3e4,
    maxAutoShots: 2,
    autoShotDraw: 0.3,
    shootOutMaxEnds: 10,
    escalation: 0.25,
    distanceMin: 50,
    distanceMax: 80,
    targetHeightMin: 1,
    targetHeightMax: 2,
    targetOffsetMax: 3,
    maxWindSpeed: 5,
    residualMaxDeg: 0.15,
    minDraw: 0.2,
    maxHoldMs: 8e3
  };
  var BOUNDS = {
    ends: [1, 20, true],
    minPauseMs: [0, 6e4, true],
    readyTimeoutMs: [1e3, 12e4, true],
    shotClockMs: [3e3, 3e5, true],
    maxAutoShots: [1, 10, true],
    autoShotDraw: [0.05, 1, false],
    shootOutMaxEnds: [0, 50, true],
    escalation: [0, 1, false],
    distanceMin: [10, 150, false],
    distanceMax: [10, 150, false],
    targetHeightMin: [0.3, 6, false],
    targetHeightMax: [0.3, 6, false],
    targetOffsetMax: [0, 20, false],
    maxWindSpeed: [0, 20, false],
    residualMaxDeg: [0, 2, false],
    minDraw: [0.01, 1, false],
    maxHoldMs: [1e3, 6e4, false]
  };
  function resolveArcheryRules(overrides) {
    const out = { ...DEFAULT_CONFIG };
    if (overrides && typeof overrides === "object") {
      const src = overrides;
      for (const key of Object.keys(BOUNDS)) {
        const v = src[key];
        if (typeof v !== "number" || !isFinite(v)) continue;
        const [lo, hi, int] = BOUNDS[key];
        let n = Math.min(hi, Math.max(lo, v));
        if (int) n = Math.round(n);
        out[key] = n;
      }
    }
    if (out.distanceMax < out.distanceMin) out.distanceMax = out.distanceMin;
    if (out.targetHeightMax < out.targetHeightMin) out.targetHeightMax = out.targetHeightMin;
    if (out.autoShotDraw < out.minDraw) out.autoShotDraw = out.minDraw;
    return out;
  }
  function findBow(id) {
    return BOWS.find((b) => b.id === id);
  }
  function findArrow(id) {
    return ARROWS.find((a) => a.id === id);
  }

  // src/mathx.ts
  var PI = 3.141592653589793;
  var TWO_PI = 6.283185307179586;
  var HALF_PI = 1.5707963267948966;
  var DEG = 0.017453292519943295;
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
  function mixSeed(a, b) {
    let h = Math.imul(a | 0, 2654435761) ^ Math.imul((b | 0) + 2135587861, 2246822507) | 0;
    h = Math.imul(h ^ h >>> 16, 2246822507);
    h = Math.imul(h ^ h >>> 13, 3266489909);
    return (h ^ h >>> 16) >>> 0;
  }
  function makeRng(seed) {
    let a = seed >>> 0;
    return () => {
      a = a + 1831565813 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function round(v, decimals) {
    let m = 1;
    for (let i = 0; i < decimals; i++) m *= 10;
    return Math.round(v * m) / m;
  }

  // src/scene.ts
  function placeSlots(ids, rng) {
    return ids.map((id) => ({ id, x: round(0.05 + 0.9 * rng(), 3), y: round(0.05 + 0.9 * rng(), 3) }));
  }
  function generateScene(config, matchSeed, end2) {
    const seed = mixSeed(matchSeed, end2 + 1);
    const rng = makeRng(seed);
    const level = end2 >= config.ends ? end2 - config.ends + 1 : 0;
    const windMax = config.maxWindSpeed * Math.min(2, 1 + config.escalation * level);
    const distBonus = Math.min(level * 3, 15);
    const distance = round(config.distanceMin + (config.distanceMax - config.distanceMin) * rng() + distBonus, 1);
    const targetHeight = round(config.targetHeightMin + (config.targetHeightMax - config.targetHeightMin) * rng(), 2);
    const targetX = round((rng() * 2 - 1) * config.targetOffsetMax, 2);
    const windSpeed = round(windMax * rng(), 2);
    const windDirDeg = round(360 * rng(), 1);
    const a = windDirDeg * DEG;
    const wind = { x: round(windSpeed * sin(a), 3), z: round(windSpeed * cos(a), 3) };
    const swaySeeds = [Math.floor(rng() * 4294967296) >>> 0, Math.floor(rng() * 4294967296) >>> 0];
    const bowPickups = placeSlots(BOWS.map((b) => b.id), rng);
    const arrowPickups = placeSlots(ARROWS.map((a2) => a2.id), rng);
    return { end: end2, seed, difficulty: level, distance, targetX, targetHeight, windSpeed, windDirDeg, wind, swaySeeds, bowPickups, arrowPickups };
  }

  // src/physics.ts
  function swayAt(scene, shooter, bow, draw, holdMs) {
    const rng = makeRng(scene.swaySeeds[shooter]);
    const f1 = 1.5 + 2 * rng(), f2 = 4 + 3 * rng(), f3 = 1.2 + 2 * rng(), f4 = 3.5 + 3 * rng();
    const p1 = TWO_PI * rng(), p2 = TWO_PI * rng(), p3 = TWO_PI * rng(), p4 = TWO_PI * rng();
    const t = holdMs / 1e3;
    const tired = holdMs > 2e3 ? 1 + (holdMs - 2e3) / 2e3 : 1;
    const amp = bow.swayDeg * (0.5 + draw) * tired;
    return {
      yawDeg: amp * (sin(f1 * t + p1) + 0.5 * sin(f2 * t + p2)) / 1.5,
      pitchDeg: 0.8 * amp * (sin(f3 * t + p3) + 0.5 * sin(f4 * t + p4)) / 1.5
    };
  }
  function residualFor(config, arrow, secretSeed) {
    const rng = makeRng(mixSeed(secretSeed, 7));
    const ang = TWO_PI * rng();
    const rad = config.residualMaxDeg * arrow.spread * rng();
    return { yawDeg: rad * cos(ang), pitchDeg: rad * sin(ang) };
  }
  function flight(scene, drag, speed, yawDeg, pitchDeg, samplePath) {
    const yr = yawDeg * DEG, pr = pitchDeg * DEG;
    const cp = cos(pr);
    let vx = speed * cp * sin(yr), vy = speed * sin(pr), vz = speed * cp * cos(yr);
    let x = 0, y = EYE_HEIGHT, z = 0;
    const D = scene.distance, wx = scene.wind.x, wz = scene.wind.z;
    const path = samplePath ? [[0, x, y, z]] : [];
    const h = STEP, hh = 0.5 * h * h;
    for (let i = 1; i <= MAX_STEPS; i++) {
      const rx = vx - wx, rz = vz - wz;
      const sp = Math.sqrt(rx * rx + vy * vy + rz * rz);
      const ax = -drag * sp * rx, ay = -GRAVITY - drag * sp * vy, az = -drag * sp * rz;
      const nx = x + vx * h + ax * hh, ny = y + vy * h + ay * hh, nz = z + vz * h + az * hh;
      vx += ax * h;
      vy += ay * h;
      vz += az * h;
      const t = i * h;
      if (nz >= D) {
        const f = (D - z) / (nz - z);
        const ix = x + (nx - x) * f, iy = y + (ny - y) * f;
        if (iy <= 0) {
          const g = y / (y - ny);
          const fx = x + (nx - x) * g, fz = z + (nz - z) * g;
          if (samplePath) path.push([round(t - h + h * g, 4), fx, 0, fz]);
          return { reached: false, floor: true, t: t - h + h * g, x: fx, y: 0, z: fz, path };
        }
        if (samplePath) path.push([round(t - h + h * f, 4), ix, iy, D]);
        return { reached: true, floor: false, t: t - h + h * f, x: ix, y: iy, z: D, path };
      }
      if (ny <= 0) {
        const g = y / (y - ny);
        const fx = x + (nx - x) * g, fz = z + (nz - z) * g;
        if (samplePath) path.push([round(t - h + h * g, 4), fx, 0, fz]);
        return { reached: false, floor: true, t: t - h + h * g, x: fx, y: 0, z: fz, path };
      }
      x = nx;
      y = ny;
      z = nz;
      if (samplePath && i % 5 === 0) path.push([round(t, 4), x, y, z]);
      if (vz <= 0) break;
    }
    if (samplePath) path.push([MAX_STEPS * h, x, y, z]);
    return { reached: false, floor: false, t: MAX_STEPS * h, x, y, z, path };
  }
  function ringFor(normDist) {
    for (const r of RINGS) if (normDist <= r.radiusNorm) return { ring: r.label, points: r.points };
    return null;
  }
  function finite(n) {
    return typeof n === "number" && isFinite(n);
  }
  function validateInput(config, input) {
    if (!input || typeof input !== "object") return "bad_input";
    if (!finite(input.yawDeg) || !finite(input.pitchDeg) || !finite(input.draw) || !finite(input.holdMs)) return "bad_input";
    if (input.yawDeg < -MAX_YAW_DEG || input.yawDeg > MAX_YAW_DEG) return "bad_input";
    if (input.pitchDeg < MIN_PITCH_DEG || input.pitchDeg > MAX_PITCH_DEG) return "bad_input";
    if (input.draw > 1 || input.holdMs < 0) return "bad_input";
    if (typeof input.bowId !== "string" || typeof input.arrowId !== "string") return "bad_equipment";
    if (!findBow(input.bowId) || !findArrow(input.arrowId)) return "bad_equipment";
    if (input.draw < config.minDraw) return "draw_too_low";
    return null;
  }
  function simulateShot(config, scene, shooter, input, secretSeed) {
    const bad = validateInput(config, input);
    if (bad) return { ok: false, reason: bad };
    const bow = findBow(input.bowId), arrow = findArrow(input.arrowId);
    const hold = Math.min(input.holdMs, config.maxHoldMs);
    const sway = swayAt(scene, shooter, bow, input.draw, hold);
    const res = residualFor(config, arrow, secretSeed);
    const yaw = input.yawDeg + sway.yawDeg + res.yawDeg;
    const pitch = input.pitchDeg + sway.pitchDeg + res.pitchDeg;
    const speed = bow.maxSpeed * Math.sqrt(input.draw);
    const f = flight(scene, arrow.drag, speed, yaw, pitch, true);
    let outcome;
    let ring = null, points = 0;
    let normDist = null, offsetX = null, offsetY = null;
    if (f.floor) outcome = "low";
    else if (!f.reached) outcome = f.y > 0 ? "over" : "low";
    else {
      const dx = f.x - scene.targetX, dy = f.y - scene.targetHeight;
      offsetX = dx;
      offsetY = dy;
      normDist = Math.sqrt(dx * dx + dy * dy) / TARGET_RADIUS;
      const r = ringFor(normDist);
      if (r) {
        outcome = "hit";
        ring = r.ring;
        points = r.points;
      } else if (Math.abs(dy) > Math.abs(dx)) outcome = dy > 0 ? "over" : "short";
      else outcome = "wide";
    }
    return {
      ok: true,
      shot: {
        outcome,
        ring,
        points,
        normDist,
        offsetX,
        offsetY,
        impact: { x: f.x, y: f.y, z: f.z },
        flightMs: Math.round(f.t * 1e3),
        speed,
        launchYawDeg: yaw,
        launchPitchDeg: pitch,
        swayYawDeg: sway.yawDeg,
        swayPitchDeg: sway.pitchDeg,
        residualYawDeg: res.yawDeg,
        residualPitchDeg: res.pitchDeg,
        path: f.path
      }
    };
  }
  function planeHeight(scene, arrow, speed, yaw, pitch) {
    const f = flight(scene, arrow.drag, speed, yaw, pitch, false);
    return f.reached ? { y: f.y, x: f.x } : { y: f.floor ? -1e9 : 1e9, x: 0 };
  }
  function suggestedAim(scene, bowId, arrowId, draw) {
    const bow = findBow(bowId), arrow = findArrow(arrowId);
    if (!bow || !arrow || !finite(draw) || draw <= 0 || draw > 1) return null;
    const speed = bow.maxSpeed * Math.sqrt(draw);
    const H = scene.targetHeight;
    let yaw = scene.targetX / scene.distance / DEG;
    let pitch = 0;
    for (let pass = 0; pass < 5; pass++) {
      let lo = MIN_PITCH_DEG, hi = NaN;
      for (let p = MIN_PITCH_DEG; p <= 50; p += 1) {
        const r = planeHeight(scene, arrow, speed, yaw, p);
        if (r.y >= H) {
          hi = p;
          break;
        }
        lo = p;
      }
      if (!(hi === hi)) return null;
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        if (planeHeight(scene, arrow, speed, yaw, mid).y >= H) hi = mid;
        else lo = mid;
      }
      pitch = (lo + hi) / 2;
      const at = planeHeight(scene, arrow, speed, yaw, pitch);
      yaw -= (at.x - scene.targetX) / scene.distance / DEG;
    }
    if (Math.abs(yaw) > MAX_YAW_DEG || pitch > MAX_PITCH_DEG) return null;
    return { yawDeg: yaw, pitchDeg: pitch };
  }

  // src/match.ts
  function clone(v) {
    return JSON.parse(JSON.stringify(v));
  }
  function other(i) {
    return i === 0 ? 1 : 0;
  }
  function firstOfEnd(end2) {
    return end2 % 2;
  }
  function isInt(n) {
    return typeof n === "number" && isFinite(n) && Math.floor(n) === n;
  }
  function createMatch(players, opts) {
    if (!Array.isArray(players) || players.length !== 2 || typeof players[0] !== "string" || typeof players[1] !== "string" || !players[0] || !players[1] || players[0] === players[1]) return { ok: false, reason: "bad_input" };
    if (!opts || !isInt(opts.seed) || !isInt(opts.nowMs)) return { ok: false, reason: "bad_input" };
    const config = resolveArcheryRules(opts.config);
    const seed = opts.seed >>> 0;
    const scene = generateScene(config, seed, 0);
    const state = {
      v: 1,
      config,
      players: [players[0], players[1]],
      seed,
      end: 0,
      turn: firstOfEnd(0),
      phase: "awaiting_ready",
      phaseSince: opts.nowMs,
      scene,
      shotsInEnd: 0,
      endPoints: [0, 0],
      scores: [0, 0],
      endHistory: [],
      autoShots: [0, 0],
      history: [],
      winner: null,
      endReason: null
    };
    return { ok: true, state, events: [{ type: "end_started", end: 0, first: state.players[state.turn], scene }] };
  }
  function playerIndex(s, id) {
    return s.players[0] === id ? 0 : s.players[1] === id ? 1 : -1;
  }
  function applyReady(state, playerId, nowMs) {
    if (state.phase === "resolved") return { ok: false, reason: "game_over" };
    if (!isInt(nowMs)) return { ok: false, reason: "bad_input" };
    if (playerIndex(state, playerId) !== state.turn) return { ok: false, reason: "not_your_turn" };
    if (state.phase !== "awaiting_ready") return { ok: false, reason: "wrong_phase" };
    if (nowMs - state.phaseSince < state.config.minPauseMs) return { ok: false, reason: "too_early" };
    const s = clone(state);
    s.phase = "aiming";
    s.phaseSince = nowMs;
    return { ok: true, state: s, events: [{ type: "ready", player: playerId, auto: false }] };
  }
  function finishShot(s, rec, idx, nowMs, events) {
    s.history.push(rec);
    s.endPoints[idx] += rec.result.points;
    s.scores[idx] += rec.result.points;
    s.shotsInEnd += 1;
    events.push({ type: "shot_resolved", player: rec.player, auto: rec.auto, secretSeed: rec.secretSeed, input: rec.input, result: rec.result, scores: [s.scores[0], s.scores[1]] });
    if (s.shotsInEnd < 2) {
      s.turn = other(idx);
      s.phase = "awaiting_ready";
      s.phaseSince = nowMs;
      return;
    }
    events.push({ type: "end_over", end: s.end, endPoints: [s.endPoints[0], s.endPoints[1]], scores: [s.scores[0], s.scores[1]] });
    s.endHistory.push([s.endPoints[0], s.endPoints[1]]);
    const regulationDone = s.end + 1 >= s.config.ends;
    if (regulationDone && s.scores[0] !== s.scores[1]) {
      end(s, s.scores[0] > s.scores[1] ? s.players[0] : s.players[1], "score", events);
      return;
    }
    if (regulationDone && s.end + 1 >= s.config.ends + s.config.shootOutMaxEnds) {
      end(s, null, "safety", events);
      return;
    }
    s.end += 1;
    s.shotsInEnd = 0;
    s.endPoints = [0, 0];
    s.turn = firstOfEnd(s.end);
    s.phase = "awaiting_ready";
    s.phaseSince = nowMs;
    s.scene = generateScene(s.config, s.seed, s.end);
    events.push({ type: "end_started", end: s.end, first: s.players[s.turn], scene: s.scene });
  }
  function end(s, winner, reason, events) {
    s.phase = "resolved";
    s.winner = winner;
    s.endReason = reason;
    events.push({ type: "match_over", winner, scores: [s.scores[0], s.scores[1]], reason });
  }
  function applyShot(state, playerId, input, ctx) {
    if (state.phase === "resolved") return { ok: false, reason: "game_over" };
    if (!ctx || !isInt(ctx.nowMs) || !isInt(ctx.secretSeed)) return { ok: false, reason: "bad_input" };
    const idx = playerIndex(state, playerId);
    if (idx !== state.turn) return { ok: false, reason: "not_your_turn" };
    if (state.phase !== "aiming") return { ok: false, reason: "wrong_phase" };
    const bad = validateInput(state.config, input);
    if (bad) return { ok: false, reason: bad };
    const seen = Math.max(0, ctx.nowMs - state.phaseSince) + 250;
    const used = { ...input, holdMs: Math.min(input.holdMs, seen, state.config.maxHoldMs) };
    const sim = simulateShot(state.config, state.scene, idx, used, ctx.secretSeed >>> 0);
    if (!sim.ok) return { ok: false, reason: sim.reason };
    const s = clone(state);
    const events = [];
    s.autoShots[idx] = 0;
    finishShot(s, { end: s.end, player: playerId, auto: false, input: used, secretSeed: ctx.secretSeed >>> 0, result: sim.shot }, idx, ctx.nowMs, events);
    return { ok: true, state: s, events };
  }
  function autoInput(config) {
    return { bowId: BOWS[0].id, arrowId: ARROWS[0].id, yawDeg: 0, pitchDeg: 0, draw: config.autoShotDraw, holdMs: 0 };
  }
  function applyTimeout(state, kind, nowMs) {
    if (state.phase === "resolved") return { ok: false, reason: "game_over" };
    if (!isInt(nowMs) || kind !== "ready" && kind !== "shot") return { ok: false, reason: "bad_input" };
    const idx = state.turn;
    const pid = state.players[idx];
    const s = clone(state);
    const events = [];
    if (kind === "ready") {
      if (state.phase !== "awaiting_ready") return { ok: false, reason: "wrong_phase" };
      s.phase = "aiming";
      s.phaseSince = nowMs;
      events.push({ type: "ready", player: pid, auto: true });
      return { ok: true, state: s, events };
    }
    if (state.phase !== "aiming") return { ok: false, reason: "wrong_phase" };
    const input = autoInput(s.config);
    const sim = simulateShot(s.config, s.scene, idx, input, mixSeed(s.seed, s.history.length + 1e3));
    if (!sim.ok) return { ok: false, reason: sim.reason };
    s.autoShots[idx] += 1;
    const count = s.autoShots[idx];
    finishShot(s, { end: s.end, player: pid, auto: true, input, secretSeed: 0, result: sim.shot }, idx, nowMs, events);
    events.push({ type: "autoshot", player: pid, count, max: s.config.maxAutoShots });
    if (count >= s.config.maxAutoShots && s.phase !== "resolved") {
      const winner = s.players[other(idx)];
      events.push({ type: "forfeit", player: pid, winner, why: "autoshots" });
      end(s, winner, "forfeit", events);
    }
    return { ok: true, state: s, events };
  }
  function removePlayer(state, playerId) {
    if (state.phase === "resolved") return { ok: false, reason: "game_over" };
    const idx = playerIndex(state, playerId);
    if (idx === -1) return { ok: false, reason: "bad_input" };
    const s = clone(state);
    const events = [];
    const winner = s.players[other(idx)];
    events.push({ type: "forfeit", player: playerId, winner, why: "left" });
    end(s, winner, "forfeit", events);
    return { ok: true, state: s, events };
  }
  function status(state) {
    const over = state.phase === "resolved";
    return {
      phase: state.phase,
      over,
      winner: state.winner,
      draw: over && state.winner === null,
      end: state.end,
      turn: over ? null : state.players[state.turn],
      scores: [state.scores[0], state.scores[1]],
      readyAvailableAt: state.phase === "awaiting_ready" ? state.phaseSince + state.config.minPauseMs : null,
      readyDeadline: state.phase === "awaiting_ready" ? state.phaseSince + state.config.readyTimeoutMs : null,
      shotDeadline: state.phase === "aiming" ? state.phaseSince + state.config.shotClockMs : null
    };
  }
  function toWire(state) {
    return clone(state);
  }
  function isArcheryState(x) {
    if (!x || typeof x !== "object") return false;
    const s = x;
    return s.v === 1 && Array.isArray(s.players) && s.players.length === 2 && typeof s.players[0] === "string" && typeof s.players[1] === "string" && (s.turn === 0 || s.turn === 1) && (s.phase === "awaiting_ready" || s.phase === "aiming" || s.phase === "resolved") && typeof s.phaseSince === "number" && isInt(s.end) && isInt(s.seed) && isInt(s.shotsInEnd) && !!s.config && typeof s.config === "object" && !!s.scene && typeof s.scene === "object" && Array.isArray(s.scores) && s.scores.length === 2 && Array.isArray(s.endPoints) && s.endPoints.length === 2 && Array.isArray(s.autoShots) && Array.isArray(s.history) && Array.isArray(s.endHistory);
  }
  function fromWire(x) {
    return isArcheryState(x) ? clone(x) : null;
  }

  // src/version.ts
  var RULES_VERSION = "0.1.0";

  // src/record.ts
  function compactState(state) {
    const s = JSON.parse(JSON.stringify(state));
    for (const rec of s.history) rec.result.path = [];
    return s;
  }
  function buildMatchRecord(setup, moves) {
    if (!setup || typeof setup !== "object") return { ok: false, reason: "bad_setup", at: -1 };
    const created = createMatch(setup.players, { seed: setup.seed, nowMs: setup.nowMs, config: setup.config });
    if (!created.ok) return { ok: false, reason: "bad_setup", at: -1 };
    let state = created.state;
    const kept = [];
    for (let i = 0; i < moves.length; i++) {
      const a = moves[i];
      if (typeof a !== "object" || a === null) return { ok: false, reason: "bad_action", at: i };
      let r;
      if (a.type === "ready" && typeof a.playerId === "string") {
        r = applyReady(state, a.playerId, a.nowMs);
        if (r.ok) kept.push({ type: "ready", playerId: a.playerId, nowMs: a.nowMs });
      } else if (a.type === "shot" && typeof a.playerId === "string" && a.input && typeof a.input === "object") {
        r = applyShot(state, a.playerId, a.input, { nowMs: a.nowMs, secretSeed: a.secretSeed });
        if (r.ok) kept.push({ type: "shot", playerId: a.playerId, nowMs: a.nowMs, secretSeed: a.secretSeed, input: { bowId: a.input.bowId, arrowId: a.input.arrowId, yawDeg: a.input.yawDeg, pitchDeg: a.input.pitchDeg, draw: a.input.draw, holdMs: a.input.holdMs } });
      } else if (a.type === "timeout" && (a.kind === "ready" || a.kind === "shot")) {
        r = applyTimeout(state, a.kind, a.nowMs);
        if (r.ok) kept.push({ type: "timeout", kind: a.kind, nowMs: a.nowMs });
      } else if (a.type === "leave" && typeof a.playerId === "string") {
        r = removePlayer(state, a.playerId);
        if (r.ok) kept.push({ type: "leave", playerId: a.playerId });
      } else {
        return { ok: false, reason: "bad_action", at: i };
      }
      if (!r.ok) return { ok: false, reason: r.reason, at: i };
      state = r.state;
    }
    return {
      ok: true,
      record: {
        setup: { players: [setup.players[0], setup.players[1]], seed: setup.seed >>> 0, nowMs: setup.nowMs, config: created.state.config },
        moves: kept,
        snapshot: compactState(state),
        rulesVersion: RULES_VERSION
      }
    };
  }

  // src/archery.ts
  var Archery = class _Archery {
    constructor(state) {
      this.state = state;
    }
    static create(players, opts) {
      const r = createMatch(players, opts);
      if (!r.ok) throw new RangeError("archery: bad players, seed or time (" + r.reason + ")");
      return { game: new _Archery(r.state), events: r.events };
    }
    static fromWire(x) {
      const s = fromWire(x);
      return s ? new _Archery(s) : null;
    }
    take(r) {
      if (!r.ok) return r;
      this.state = r.state;
      return { ok: true, events: r.events };
    }
    ready(playerId, nowMs) {
      return this.take(applyReady(this.state, playerId, nowMs));
    }
    shoot(playerId, input, ctx) {
      return this.take(applyShot(this.state, playerId, input, ctx));
    }
    timeout(kind, nowMs) {
      return this.take(applyTimeout(this.state, kind, nowMs));
    }
    remove(playerId) {
      return this.take(removePlayer(this.state, playerId));
    }
    status() {
      return status(this.state);
    }
    toWire() {
      return toWire(this.state);
    }
  };

  exports.ARROWS = ARROWS;
  exports.Archery = Archery;
  exports.BOWS = BOWS;
  exports.DEFAULT_CONFIG = DEFAULT_CONFIG;
  exports.EYE_HEIGHT = EYE_HEIGHT;
  exports.GRAVITY = GRAVITY;
  exports.MAX_PITCH_DEG = MAX_PITCH_DEG;
  exports.MAX_YAW_DEG = MAX_YAW_DEG;
  exports.MIN_PITCH_DEG = MIN_PITCH_DEG;
  exports.RINGS = RINGS;
  exports.RULES_VERSION = RULES_VERSION;
  exports.TARGET_RADIUS = TARGET_RADIUS;
  exports.applyReady = applyReady;
  exports.applyShot = applyShot;
  exports.applyTimeout = applyTimeout;
  exports.buildMatchRecord = buildMatchRecord;
  exports.compactState = compactState;
  exports.createMatch = createMatch;
  exports.findArrow = findArrow;
  exports.findBow = findBow;
  exports.flight = flight;
  exports.fromWire = fromWire;
  exports.generateScene = generateScene;
  exports.isArcheryState = isArcheryState;
  exports.removePlayer = removePlayer;
  exports.residualFor = residualFor;
  exports.resolveArcheryRules = resolveArcheryRules;
  exports.ringFor = ringFor;
  exports.simulateShot = simulateShot;
  exports.status = status;
  exports.suggestedAim = suggestedAim;
  exports.swayAt = swayAt;
  exports.toWire = toWire;
  exports.validateInput = validateInput;

  return exports;

})({});
//# sourceMappingURL=index.global.js.map
//# sourceMappingURL=index.global.js.map