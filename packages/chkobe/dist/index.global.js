var BetaGamerChkobe = (function (exports) {
  'use strict';

  // src/rules.ts
  var CHKOBE_MIN_PLAYERS = 2;
  var CHKOBE_MAX_PLAYERS = 4;
  var CHKOBE_RULES = {
    maxPlayers: CHKOBE_MAX_PLAYERS,
    minPlayers: CHKOBE_MIN_PLAYERS,
    deck: "standard52+jokers",
    initialHandSize: 7,
    drawOnNoMatch: 1,
    allowPickupStacking: true,
    checkRequired: true,
    checkPenalty: 1,
    winCondition: "first_empty",
    turnDirection: "clockwise",
    cardWeights: {
      JOKER: 40,
      A: 11,
      K: 2,
      Q: 3,
      J: 20,
      "10": 10,
      "2": 2,
      default: 1
    },
    specialCards: {
      // A 7 makes the next player pick up 2. Nothing can be stacked on it, and nothing counters it
      // (the commented-out lines in the original rules file are the options that were left off).
      "7": { action: "draw", amount: 2, stackable: false },
      A: { action: "skip" },
      J: { action: "change_suit" },
      // A joker makes the next player pick up 4. It is red or black and is played on a card of its own colour
      // (red: hearts and diamonds, black: spades and clubs) or on another joker. It is not wild.
      JOKER: { action: "draw", amount: 4, stackable: false }
    },
    suitRules: {
      JOKER_RED: ["hearts", "diamonds"],
      JOKER_BLACK: ["spades", "clubs"]
    },
    matchRules: { canMatchByRank: true, canMatchBySuit: true },
    wildRanks: ["J"]
  };

  // src/teams.ts
  function playerTeam(groups, playerId) {
    var _a;
    return (_a = groups.find((g) => g.includes(playerId))) != null ? _a : [playerId];
  }
  function isTeamFinished(groups, playerId, finishedSet) {
    return playerTeam(groups, playerId).every((id) => finishedSet.has(id));
  }
  function resolveWinnersByScore(groups, scoreOf) {
    const teamScores = groups.map((team) => ({
      team,
      total: team.reduce((sum, id) => sum + scoreOf(id), 0)
    }));
    teamScores.sort((a, b) => b.total - a.total);
    const top = teamScores[0].total;
    return teamScores.filter((t) => t.total === top).flatMap((t) => t.team);
  }

  // src/game.ts
  function cloneTable(table) {
    return {
      discardPile: table.discardPile.slice(),
      deckCount: table.deckCount,
      currentTurn: table.currentTurn,
      activeSuit: table.activeSuit,
      pendingPickup: table.pendingPickup ? { ...table.pendingPickup } : null,
      finishedPlayers: table.finishedPlayers.slice(),
      gameOver: table.gameOver,
      winners: table.winners.slice(),
      players: table.players.map((p) => {
        const copy = { id: p.id, handCount: p.handCount, declaredCheck: p.declaredCheck };
        if (p.position !== void 0) copy.position = p.position;
        return copy;
      })
    };
  }
  function topCard(table) {
    return table.discardPile[table.discardPile.length - 1];
  }
  function dirOffset(table, rules, from, offset) {
    const dir = rules.turnDirection === "counter_clockwise" ? -1 : 1;
    const total = table.players.length;
    return ((from + dir * offset) % total + total) % total;
  }
  function defaultGroups(table) {
    return table.players.map((p) => [p.id]);
  }
  function canPlay(table, card, playerId, rules = CHKOBE_RULES) {
    var _a, _b, _c, _d, _e, _f;
    if (table.gameOver) return false;
    const player = table.players[table.currentTurn];
    if (!player || player.id !== playerId) return false;
    const top = topCard(table);
    if (!top) return false;
    const { matchRules, specialCards, suitRules } = rules;
    if (card.isJoker && ((_a = specialCards["JOKER"]) == null ? void 0 : _a.wild)) return true;
    if (((_b = rules.wildRanks) == null ? void 0 : _b.includes(card.rank)) && !table.pendingPickup) return true;
    if (table.pendingPickup) {
      const topRule = specialCards[top.rank];
      if (!(topRule == null ? void 0 : topRule.stackable)) return false;
      const allowed = [...(_c = topRule.stackableWith) != null ? _c : [], ...(_d = topRule.counters) != null ? _d : [], ...(_e = topRule.passers) != null ? _e : []];
      return allowed.includes(card.rank);
    }
    if (card.isJoker && top.isJoker) return true;
    const effectiveSuit = (_f = table.activeSuit) != null ? _f : top.isJoker ? top.suit === "red" ? suitRules.JOKER_RED : suitRules.JOKER_BLACK : [top.suit];
    const wanted = Array.isArray(effectiveSuit) ? effectiveSuit : [effectiveSuit];
    const cardSuits = card.isJoker ? card.suit === "red" ? suitRules.JOKER_RED : suitRules.JOKER_BLACK : [card.suit];
    const suitMatch = cardSuits.some((s) => wanted.includes(s));
    if (matchRules.canMatchBySuit && suitMatch) return true;
    if (matchRules.canMatchByRank && card.rank === top.rank) return true;
    return false;
  }
  function legalPlays(table, hand, playerId, rules = CHKOBE_RULES) {
    return hand.filter((card) => canPlay(table, card, playerId, rules));
  }
  function mustDeclareCheck(table, playerId, rules = CHKOBE_RULES) {
    const player = table.players.find((p) => p.id === playerId);
    return !!player && player.handCount === 2 && rules.checkRequired;
  }
  function applyPlay(table, play, rules = CHKOBE_RULES, options = {}) {
    var _a, _b, _c, _d, _e, _f;
    if (table.gameOver) return { ok: false, reason: "game_over" };
    const idx = table.players.findIndex((p) => p.id === play.playerId);
    if (idx === -1) return { ok: false, reason: "player_not_found" };
    if (idx !== table.currentTurn) return { ok: false, reason: "not_your_turn" };
    if (table.players[idx].handCount <= 0) return { ok: false, reason: "no_cards" };
    const card = play.card;
    if (!canPlay(table, card, play.playerId, rules)) return { ok: false, reason: "invalid_card" };
    const next = cloneTable(table);
    const events = [];
    const player = next.players[idx];
    const previousTop = topCard(table);
    player.handCount -= 1;
    next.discardPile.push(card);
    next.activeSuit = null;
    events.push({ type: "played", playerId: play.playerId, card });
    const rule = rules.specialCards[card.rank];
    if (next.pendingPickup) {
      const topRule = rules.specialCards[previousTop.rank];
      if ((_a = topRule == null ? void 0 : topRule.counters) == null ? void 0 : _a.includes(card.rank)) {
        next.pendingPickup = null;
        events.push({ type: "pickup_countered" });
      } else if ((_b = topRule == null ? void 0 : topRule.passers) == null ? void 0 : _b.includes(card.rank)) {
        next.pendingPickup.targetPlayerIndex = dirOffset(next, rules, table.currentTurn, 1);
        events.push({ type: "pickup_passed", targetPlayerIndex: next.pendingPickup.targetPlayerIndex });
      } else if (((_c = topRule == null ? void 0 : topRule.stackableWith) == null ? void 0 : _c.includes(card.rank)) && (rule == null ? void 0 : rule.action) === "draw") {
        next.pendingPickup.total += (_d = rule.amount) != null ? _d : 0;
        next.pendingPickup.targetPlayerIndex = dirOffset(next, rules, table.currentTurn, 1);
        events.push({ type: "pickup_stacked", total: next.pendingPickup.total, targetPlayerIndex: next.pendingPickup.targetPlayerIndex });
      }
    } else if (rule) {
      if (rule.action === "draw") {
        next.pendingPickup = { total: (_e = rule.amount) != null ? _e : 0, targetPlayerIndex: dirOffset(next, rules, table.currentTurn, 1) };
        events.push({ type: "pickup_started", total: next.pendingPickup.total, targetPlayerIndex: next.pendingPickup.targetPlayerIndex });
      } else if (rule.action === "change_suit") {
        next.activeSuit = (_f = play.declaredSuit) != null ? _f : null;
        events.push({ type: "suit_changed", suit: next.activeSuit });
      }
    }
    if (player.handCount === 0) {
      const settled = finishPlayer(next, idx, rules, options, events);
      if (!settled) return { ok: false, reason: "hands_required" };
      if (next.gameOver) return { ok: true, table: next, events };
    }
    if ((rule == null ? void 0 : rule.action) === "skip" && !next.pendingPickup) {
      next.currentTurn = dirOffset(next, rules, next.currentTurn, 2);
    } else if (next.pendingPickup) {
      next.currentTurn = next.pendingPickup.targetPlayerIndex;
    } else {
      next.currentTurn = dirOffset(next, rules, next.currentTurn, 1);
    }
    return { ok: true, table: next, events };
  }
  function finishPlayer(next, idx, rules, options, events) {
    var _a;
    const player = next.players[idx];
    const groups = (_a = options.groups) != null ? _a : defaultGroups(next);
    player.position = next.finishedPlayers.length + 1;
    next.finishedPlayers.push(player.id);
    events.push({ type: "finished", playerId: player.id, position: player.position });
    const finishedSet = new Set(next.finishedPlayers);
    const team = playerTeam(groups, player.id);
    if (rules.winCondition === "first_empty") {
      next.gameOver = true;
      next.winners = team.slice();
      events.push({ type: "game_over", winners: next.winners.slice() });
      return true;
    }
    if (rules.winCondition === "last_standing") {
      if (!isTeamFinished(groups, player.id, finishedSet)) return true;
      const remaining = next.players.filter((p) => p.handCount > 0);
      if (remaining.length <= 1) {
        if (remaining.length === 1) {
          remaining[0].position = next.players.length;
          next.finishedPlayers.push(remaining[0].id);
        }
        next.gameOver = true;
        next.winners = next.finishedPlayers.slice();
        events.push({ type: "game_over", winners: next.winners.slice() });
      }
      return true;
    }
    if (rules.winCondition === "weighted_score") {
      if (!options.hands) return false;
      const weights = rules.cardWeights;
      const weight = (c) => {
        var _a2, _b;
        return (_b = (_a2 = weights[c.rank]) != null ? _a2 : weights["default"]) != null ? _b : 1;
      };
      const handWeight = (id) => {
        var _a2;
        const p = next.players.find((pl) => pl.id === id);
        return p ? ((_a2 = options.hands[id]) != null ? _a2 : []).reduce((sum, c) => sum + weight(c), 0) : 0;
      };
      next.gameOver = true;
      next.winners = resolveWinnersByScore(groups, (id) => -handWeight(id));
      events.push({ type: "game_over", winners: next.winners.slice() });
    }
    return true;
  }
  function drawPlan(table, playerId, rules = CHKOBE_RULES) {
    if (table.gameOver) return { ok: false, reason: "game_over" };
    const idx = table.players.findIndex((p) => p.id === playerId);
    if (idx === -1) return { ok: false, reason: "player_not_found" };
    if (idx !== table.currentTurn) return { ok: false, reason: "not_your_turn" };
    if (table.pendingPickup && table.pendingPickup.targetPlayerIndex === idx) {
      return { ok: true, kind: "pickup", count: table.pendingPickup.total };
    }
    return { ok: true, kind: "voluntary", count: rules.drawOnNoMatch };
  }
  function applyDraw(table, playerId, drawn, rules = CHKOBE_RULES, options = {}) {
    const plan = drawPlan(table, playerId, rules);
    if (!plan.ok) return { ok: false, reason: plan.reason };
    if (!Number.isInteger(drawn) || drawn < 0) return { ok: false, reason: "bad_count" };
    const next = cloneTable(table);
    const idx = next.currentTurn;
    const player = next.players[idx];
    player.handCount += drawn;
    player.declaredCheck = false;
    if (plan.kind === "pickup") next.pendingPickup = null;
    next.currentTurn = dirOffset(next, rules, next.currentTurn, 1);
    applyDeckEffects(next, table, drawn, options);
    return { ok: true, table: next, events: [{ type: "drew", playerId, count: drawn, absorbedPickup: plan.kind === "pickup" }] };
  }
  function applyPenalty(table, playerId, drawn, options = {}) {
    const idx = table.players.findIndex((p) => p.id === playerId);
    if (idx === -1) return { ok: false, reason: "player_not_found" };
    if (!Number.isInteger(drawn) || drawn < 0) return { ok: false, reason: "bad_count" };
    const next = cloneTable(table);
    const player = next.players[idx];
    player.handCount += drawn;
    player.declaredCheck = false;
    applyDeckEffects(next, table, drawn, options);
    return { ok: true, table: next, events: [{ type: "drew", playerId, count: drawn, absorbedPickup: false }] };
  }
  function applyDeckEffects(next, before, drawn, options) {
    var _a;
    if (options.reshuffled && next.discardPile.length > 1) next.discardPile = [next.discardPile[next.discardPile.length - 1]];
    next.deckCount = (_a = options.deckCount) != null ? _a : Math.max(0, before.deckCount - drawn);
  }
  function declareCheck(table, playerId) {
    const idx = table.players.findIndex((p) => p.id === playerId);
    if (idx === -1) return { ok: false, reason: "player_not_found" };
    if (table.players[idx].handCount !== 1) return { ok: false, reason: "needs_one_card" };
    const next = cloneTable(table);
    next.players[idx].declaredCheck = true;
    return { ok: true, table: next, events: [{ type: "check_declared", playerId }] };
  }
  function removePlayer(table, groups, playerId, rules = CHKOBE_RULES) {
    const idx = table.players.findIndex((p) => p.id === playerId);
    if (idx === -1) return { table, groups };
    const next = cloneTable(table);
    const wasCurrent = idx === next.currentTurn;
    const nextId = next.players[wasCurrent ? dirOffset(next, rules, next.currentTurn, 1) : next.currentTurn].id;
    next.players.splice(idx, 1);
    const nextGroups = groups.map((team) => team.filter((id) => id !== playerId));
    if (next.players.length === 0) return { table: next, groups: nextGroups };
    next.currentTurn = next.players.findIndex((p) => p.id === nextId);
    if (wasCurrent) next.pendingPickup = null;
    return { table: next, groups: nextGroups };
  }

  // src/version.ts
  var RULES_VERSION = "0.1.0";

  // src/record.ts
  var clone = (value) => JSON.parse(JSON.stringify(value));
  function buildMatchRecord(setup, moves) {
    var _a, _b;
    const rules = (_a = setup.rules) != null ? _a : CHKOBE_RULES;
    let table = clone(setup.table);
    let groups = clone((_b = setup.groups) != null ? _b : table.players.map((p) => [p.id]));
    const start = { table: clone(table), groups: clone(groups), rules: clone(rules) };
    const kept = [];
    for (let i = 0; i < moves.length; i++) {
      const a = moves[i];
      if (typeof a !== "object" || a === null || typeof a.playerId !== "string") {
        return { ok: false, reason: "bad_action", at: i };
      }
      if (a.type === "play") {
        const r = applyPlay(table, { playerId: a.playerId, card: a.card, declaredSuit: a.declaredSuit }, rules, { groups });
        if (!r.ok) return { ok: false, reason: r.reason, at: i };
        table = r.table;
        kept.push(clone(a));
      } else if (a.type === "draw" || a.type === "penalty") {
        if (table.gameOver) return { ok: false, reason: "game_over", at: i };
        const options = { reshuffled: a.reshuffled, deckCount: a.deckCount };
        const r = a.type === "draw" ? applyDraw(table, a.playerId, a.count, rules, options) : applyPenalty(table, a.playerId, a.count, options);
        if (!r.ok) return { ok: false, reason: r.reason, at: i };
        table = r.table;
        kept.push(clone(a));
      } else if (a.type === "check") {
        if (table.gameOver) return { ok: false, reason: "game_over", at: i };
        const r = declareCheck(table, a.playerId);
        if (!r.ok) return { ok: false, reason: r.reason, at: i };
        table = r.table;
        kept.push({ type: "check", playerId: a.playerId });
      } else if (a.type === "remove") {
        if (table.gameOver) return { ok: false, reason: "game_over", at: i };
        if (!table.players.some((p) => p.id === a.playerId)) return { ok: false, reason: "bad_action", at: i };
        const out = removePlayer(table, groups, a.playerId, rules);
        table = out.table;
        groups = out.groups;
        kept.push({ type: "remove", playerId: a.playerId });
      } else {
        return { ok: false, reason: "bad_action", at: i };
      }
    }
    return { ok: true, record: { setup: start, moves: kept, snapshot: { table, groups }, rulesVersion: RULES_VERSION } };
  }

  // src/table.ts
  function isChkobeTable(value) {
    if (typeof value !== "object" || value === null) return false;
    const t = value;
    if (!Array.isArray(t.discardPile) || t.discardPile.length === 0) return false;
    if (!t.discardPile.every((c) => typeof c === "object" && c !== null && typeof c.id === "string" && typeof c.rank === "string")) return false;
    if (typeof t.deckCount !== "number" || !Number.isInteger(t.currentTurn) || typeof t.gameOver !== "boolean") return false;
    if (!Array.isArray(t.players) || !Array.isArray(t.finishedPlayers) || !Array.isArray(t.winners)) return false;
    return t.players.every(
      (p) => typeof p === "object" && p !== null && typeof p.id === "string" && Number.isInteger(p.handCount) && typeof p.declaredCheck === "boolean"
    );
  }
  var Chkobe = class {
    constructor(table, opts = {}) {
      var _a, _b;
      if (!isChkobeTable(table)) throw new TypeError("Invalid chkobe table");
      this.current = cloneTable(table);
      this.rules = (_a = opts.rules) != null ? _a : CHKOBE_RULES;
      this.teams = ((_b = opts.groups) != null ? _b : this.current.players.map((p) => [p.id])).map((g) => g.slice());
    }
    /** A plain-JSON copy of the public table. */
    state() {
      return cloneTable(this.current);
    }
    isGameOver() {
      return this.current.gameOver;
    }
    /** The id of whoever moves next. */
    turnPlayerId() {
      var _a;
      return (_a = this.current.players[this.current.currentTurn]) == null ? void 0 : _a.id;
    }
    canPlay(card, playerId) {
      return canPlay(this.current, card, playerId, this.rules);
    }
    legalPlays(hand, playerId) {
      return legalPlays(this.current, hand, playerId, this.rules);
    }
    /** Play a card; updates the table on success. */
    play(play, hands) {
      const result = applyPlay(this.current, play, this.rules, { groups: this.teams, hands });
      if (result.ok) this.current = result.table;
      return result;
    }
    drawPlan(playerId) {
      return drawPlan(this.current, playerId, this.rules);
    }
    /** Record that the player drew `drawn` cards (which cards is the server's secret); updates the table on success. */
    draw(playerId, drawn, options) {
      const result = applyDraw(this.current, playerId, drawn, this.rules, options);
      if (result.ok) this.current = result.table;
      return result;
    }
    /** Record the "check" penalty draw; updates the table on success. */
    penalty(playerId, drawn, options) {
      const result = applyPenalty(this.current, playerId, drawn, options);
      if (result.ok) this.current = result.table;
      return result;
    }
    declareCheck(playerId) {
      const result = declareCheck(this.current, playerId);
      if (result.ok) this.current = result.table;
      return result;
    }
    /** A player leaves (AFK forfeit); updates the table and the teams. */
    removePlayer(playerId) {
      const out = removePlayer(this.current, this.teams, playerId, this.rules);
      this.current = out.table;
      this.teams = out.groups;
    }
  };

  exports.CHKOBE_MAX_PLAYERS = CHKOBE_MAX_PLAYERS;
  exports.CHKOBE_MIN_PLAYERS = CHKOBE_MIN_PLAYERS;
  exports.CHKOBE_RULES = CHKOBE_RULES;
  exports.Chkobe = Chkobe;
  exports.RULES_VERSION = RULES_VERSION;
  exports.applyDraw = applyDraw;
  exports.applyPenalty = applyPenalty;
  exports.applyPlay = applyPlay;
  exports.buildMatchRecord = buildMatchRecord;
  exports.canPlay = canPlay;
  exports.cloneTable = cloneTable;
  exports.declareCheck = declareCheck;
  exports.drawPlan = drawPlan;
  exports.isChkobeTable = isChkobeTable;
  exports.isTeamFinished = isTeamFinished;
  exports.legalPlays = legalPlays;
  exports.mustDeclareCheck = mustDeclareCheck;
  exports.playerTeam = playerTeam;
  exports.removePlayer = removePlayer;
  exports.resolveWinnersByScore = resolveWinnersByScore;
  exports.topCard = topCard;

  return exports;

})({});
//# sourceMappingURL=index.global.js.map
//# sourceMappingURL=index.global.js.map