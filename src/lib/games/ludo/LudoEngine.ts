/**
 * LudoEngine.ts
 *
 * Design principles:
 *   1. Math over if-chains — position arithmetic replaces conditional trees
 *   2. Single-responsibility pure functions — easy to test and reason about
 *   3. All variant behaviour comes from LudoRules — engine has no hardcoded rules
 */

import { LudoRules, LudoColor, LUDO_COLORS } from './rules';
import { BotBiasMap, favorableOutcomeProbability } from '../shared/bot-bias';

// ── Public types ──────────────────────────────────────────────────────────────

export interface LudoToken {
  id:       string;   // '{color}_{index}'
  color:    LudoColor;
  index:    number;   // 0-3
  /**
   * -1    = home base (not started)
   *  0-51 = main path (absolute board position)
   * 52-56 = home straight (52 = first step in)
   *  57   = finished
   */
  position: number;
  finished: boolean;
}

export interface LudoPlayerState {
  id:     string;
  color:  LudoColor;
  tokens: LudoToken[];
  rank?:  number;
}

export interface LudoGameState {
  players:          LudoPlayerState[];
  currentTurn:      number;
  dice:             number | null;
  rolled:           boolean;
  consecutiveSixes: number;
  movableTokens:    string[];
  gameOver:         boolean;
  winners:          string[];
  lastEvent?:       LudoEvent;
}

export type LudoEvent =
  | { type: 'rolled';   playerId: string; dice: number }
  | { type: 'moved';    playerId: string; tokenId: string; from: number; to: number }
  | { type: 'captured'; playerId: string; tokenId: string; capturedTokenId: string }
  | { type: 'finished'; playerId: string; tokenId: string }
  | { type: 'stacked';  playerId: string; tokenId: string; position: number; stackSize: number };

// ── Board constants ───────────────────────────────────────────────────────────

const COLOR_START: Record<LudoColor, number> = {
  // 🐛 Updated to match LudoBoard.tsx's rebuilt PATH exactly — spawn
  // is now the SAME cell as each color's start (index 0 of its own
  // 13-cell block), confirmed directly against real board coordinates:
  // red=0, blue=13, yellow=26, green=39.
  red:    0,
  blue:   13,
  yellow: 26,
  green:  39,
};

// 🐛 Reverted from 56 back to 52 — the standard Ludo count. An earlier
// fix grew this to 56 to solve a connectivity problem that turned out
// to be based on a wrong premise (see LudoBoard.tsx's own PATH
// comment) — confirmed directly against a real board's exact
// coordinates that the ring really is 52 cells, with 4 confirmed
// "corner-cut" transitions that aren't strictly orthogonal on the
// grid but are correct.
const BOARD_SIZE          = 52;
const HOME_STRAIGHT_START = 52;
const FINISHED            = 57;

// ── Pure math helpers ─────────────────────────────────────────────────────────

/**
 * Local step → absolute board position.
 * Math: (start - 1 + localStep) mod BOARD_SIZE (52)
 */
function absolutePos(color: LudoColor, localStep: number): number {
  return (COLOR_START[color] - 1 + localStep) % BOARD_SIZE;
}

/**
 * Absolute board position → local steps walked.
 * Math: (absPos - start + 1 + BOARD_SIZE) mod BOARD_SIZE (52)  (+BOARD_SIZE prevents negative modulo)
 */
function localStep(color: LudoColor, absPos: number): number {
  return ((absPos - (COLOR_START[color] - 1)) % BOARD_SIZE + BOARD_SIZE) % BOARD_SIZE || BOARD_SIZE;
}

const inHomeStraight = (t: LudoToken): boolean =>
  t.position >= HOME_STRAIGHT_START && t.position < FINISHED;

const homeStraightStep = (t: LudoToken): number =>
  t.position - HOME_STRAIGHT_START;

/**
 * Compute landing position after rolling `dice` from current token state.
 *
 * Returns:
 *  -2  = cannot move (at base without enough sixes, or would overshoot)
 *  -1  = stays at base (shouldn't happen — callers should check -2)
 *  0-51 = main path
 *  52-56 = home straight
 *  57  = finished
 *
 * Fix 3: uses rules.sixesToStart instead of hardcoded `dice === 6`
 */
function landingPosition(
  token:    LudoToken,
  dice:     number,
  rules:    LudoRules,
  /** How many consecutive sixes this player has rolled so far this turn */
  sixesSoFar: number = 1,
): number {
  // ── Home base ──────────────────────────────────────────────────────────────
  if (token.position === -1) {
    // Fix 3: respect sixesToStart — for sixesToStart=2, need 2 sixes in a row
    const effectiveSixes = dice === 6 ? sixesSoFar : 0;
    return effectiveSixes >= rules.sixesToStart ? absolutePos(token.color, 1) : -2;
  }

  if (token.position === FINISHED) return -2;

  // ── Home straight ──────────────────────────────────────────────────────────
  if (inHomeStraight(token)) {
    const newStep = homeStraightStep(token) + dice;
    if (newStep === rules.homeStraightLen) return FINISHED;    // exact finish
    if (newStep >  rules.homeStraightLen) return -2;           // overshoot
    return HOME_STRAIGHT_START + newStep;
  }

  // ── Main path ──────────────────────────────────────────────────────────────
  const local    = localStep(token.color, token.position);
  const newLocal = local + dice;
  // 🐛 Same off-by-one class as the home-entry formula below — this
  // was rejecting the one legitimate roll that should land a token
  // EXACTLY on FINISHED in a single move (starting from the ring's
  // very last cell, e.g. red at (7,0), rolling a 6: 51+6=57, which
  // should finish outright) as an illegal overshoot instead. Was
  // BOARD_SIZE-1+homeStraightLen (56); correct max is
  // BOARD_SIZE+homeStraightLen (57) — newLocal===57 is a legitimate
  // exact finish, not an overshoot.
  const totalLen = BOARD_SIZE + rules.homeStraightLen;

  if (newLocal > totalLen) return -2;  // overshoot home entirely

  if (newLocal > BOARD_SIZE - 1) {
    // 🐛 Real, pre-existing bug fixed here — confirmed directly against
    // a reported live move and verified by computation before touching
    // this: a token exactly 1 step past the ring's last cell (newLocal
    // === BOARD_SIZE, i.e. 52) should land on the FIRST home-straight
    // cell (homeStraightStep 0), but the old formula
    // (newLocal - (BOARD_SIZE-1)) gave 1 instead of 0 — landing one
    // cell too far into the home stretch for every single home-entry
    // move, and additionally overflowing the 5-cell home-straight array
    // entirely on the one roll that should have landed exactly on its
    // last cell. Not something the board-geometry fix introduced —
    // this formula was untouched by that; the geometry fix just made
    // the visual path finally correct enough for this pre-existing
    // off-by-one to actually surface as a wrong destination cell.
    return HOME_STRAIGHT_START + (newLocal - BOARD_SIZE);
  }

  return absolutePos(token.color, newLocal);
}

// ── Stack helpers ─────────────────────────────────────────────────────────────

function stackSize(player: LudoPlayerState, pos: number): number {
  return player.tokens.filter(t => t.position === pos && !t.finished).length;
}

function isEffectivelySafe(pos: number, player: LudoPlayerState, rules: LudoRules): boolean {
  if (rules.safeSquares.includes(pos)) return true;
  if (rules.stackActivatesSafeZone && stackSize(player, pos) >= 2) return true;
  return false;
}

/**
 * Fix 4: Check if an opponent stack blocks the destination.
 * A square is blocked if an opponent has 2+ tokens there and stackBlocksPath is true.
 */
function isBlockedByOpponent(
  dest:    number,
  color:   LudoColor,
  players: LudoPlayerState[],
  rules:   LudoRules,
): boolean {
  if (!rules.stackBlocksPath) return false;
  if (dest < 0 || dest >= BOARD_SIZE) return false;  // home straight is never blocked
  for (const p of players) {
    if (p.color === color) continue;
    if (stackSize(p, dest) >= 2) return true;
  }
  return false;
}

/**
 * Fix 4: Check if the path between current position and destination is blocked.
 * A blocked square on the path prevents movement past it.
 */
function isPathBlocked(
  token:   LudoToken,
  dest:    number,
  players: LudoPlayerState[],
  rules:   LudoRules,
): boolean {
  if (!rules.stackBlocksPath) return false;
  if (token.position === -1 || inHomeStraight(token) || dest >= HOME_STRAIGHT_START) return false;

  const fromLocal = localStep(token.color, token.position);
  const toLocal   = localStep(token.color, dest);
  if (toLocal <= fromLocal) return false;  // wrapped — complex case, skip for now

  // Check every square between current and dest (exclusive of dest itself)
  for (let step = fromLocal + 1; step < toLocal; step++) {
    const square = absolutePos(token.color, step);
    for (const p of players) {
      if (p.color === token.color) continue;
      if (stackSize(p, square) >= 2) return true;
    }
  }
  return false;
}


// ── Engine ────────────────────────────────────────────────────────────────────

export class LudoEngine {
  private rules:         LudoRules;
  private state:         LudoGameState;
  private finishedCount: number = 0;
  /**
   * Per-player difficulty/elo for bots only — never populated for real
   * players (see session-auth.ts's botSecret check). Empty object = every
   * roll is plain Math.random(), byte-for-byte the pre-existing behavior.
   */
  private botBias:       BotBiasMap;

  constructor(rules: LudoRules, playerIds: string[], colors?: LudoColor[], botBias: BotBiasMap = {}) {
    this.rules = rules;
    this.botBias = botBias;
    const cols = colors ?? LUDO_COLORS.slice(0, playerIds.length);
    this.state = {
      players: playerIds.map((id, i) => ({
        id,
        color:  cols[i],
        tokens: Array.from({ length: rules.tokensPerPlayer }, (_, j) => ({
          id:       `${cols[i]}_${j}`,
          color:    cols[i],
          index:    j,
          position: -1,
          finished: false,
        })),
      })),
      currentTurn:      0,
      dice:             null,
      rolled:           false,
      consecutiveSixes: 0,
      movableTokens:    [],
      gameOver:         false,
      winners:          [],
    };
  }

  getState(): LudoGameState {
    return JSON.parse(JSON.stringify(this.state));
  }

  loadState(state: LudoGameState): void {
    this.state = state;
    // finishedCount isn't part of the serialized state — it's an internal
    // counter used only to assign sequential `rank` values as players
    // finish (see handlePlayerFinished below). Derivable from state
    // itself: it always equals the highest rank already assigned, since
    // ranks are handed out as 1, 2, 3... in finish order. Deriving it
    // here (rather than in the caller) means any future loadState() call
    // gets this right automatically, not just the rehydrate-revive path
    // this was added for.
    this.finishedCount = Math.max(0, ...state.players.map(p => p.rank ?? 0));
  }

  // ── Roll ──────────────────────────────────────────────────────────────────

  rollDice(playerId: string): LudoGameState | string {
    const s = this.state;
    if (s.gameOver)                               return 'Game is over';
    if (s.players[s.currentTurn].id !== playerId) return 'Not your turn';
    if (s.rolled)                                 return 'Already rolled';

    const favorable = Math.random() < favorableOutcomeProbability(this.botBias[playerId]);
    const dice = favorable ? this.pickFavorableDice(s.players[s.currentTurn]) : this.rollValue();
    s.dice     = dice;
    s.rolled   = true;
    s.lastEvent = { type: 'rolled', playerId, dice };

    if (dice === 6) {
      s.consecutiveSixes++;
      if (s.consecutiveSixes >= this.rules.maxConsecutiveSixes) {
        s.consecutiveSixes = 0;
        s.dice   = null;
        s.rolled = false;
        this.nextTurn();
        return this.getState();
      }
    } else {
      s.consecutiveSixes = 0;
    }

    s.movableTokens = this.computeMovable(s.players[s.currentTurn], dice);

    if (s.movableTokens.length === 0) {
      s.dice   = null;
      s.rolled = false;
      this.nextTurn();
    }

    return this.getState();
  }

  // ── Move ──────────────────────────────────────────────────────────────────

  moveToken(playerId: string, tokenId: string): LudoGameState | string {
    const s = this.state;
    if (s.gameOver)                               return 'Game is over';
    if (s.players[s.currentTurn].id !== playerId) return 'Not your turn';
    if (s.dice === null)                          return 'Roll first';
    if (!s.movableTokens.includes(tokenId))       return 'Token cannot move';

    const player = s.players[s.currentTurn];
    const token  = player.tokens.find(t => t.id === tokenId)!;
    const dice   = s.dice;
    const from   = token.position;
    const dest   = landingPosition(token, dice, this.rules, s.consecutiveSixes);

    if (dest === -2) return 'Cannot move — would overshoot or no sixes';

    // Fix 4: enforce stack block — destination blocked by opponent
    if (isBlockedByOpponent(dest, token.color, s.players, this.rules)) {
      return 'Destination is blocked by an opponent stack';
    }

    // Fix 4: enforce path block — path to destination blocked
    if (isPathBlocked(token, dest, s.players, this.rules)) {
      return 'Path is blocked by an opponent stack';
    }

    token.position = dest;
    token.finished = dest === FINISHED;

    // Capture
    let captured        = false;
    let capturedTokenId: string | undefined;

    if (dest >= 0 && dest < BOARD_SIZE && !isEffectivelySafe(dest, player, this.rules)) {
      for (const other of s.players) {
        if (other.id === playerId) continue;
        for (const ot of other.tokens) {
          if (ot.position === dest && !ot.finished) {
            ot.position     = -1;
            captured        = true;
            capturedTokenId = ot.id;
          }
        }
      }
    }

    // Stack event
    if (this.rules.stackActivatesSafeZone && dest >= 0 && dest < BOARD_SIZE) {
      const sz = stackSize(player, dest);
      if (sz >= 2) {
        s.lastEvent = { type: 'stacked', playerId, tokenId, position: dest, stackSize: sz };
      }
    }

    if (token.finished) {
      s.lastEvent = { type: 'finished', playerId, tokenId };
      this.checkPlayerFinished(player);
    } else if (captured && capturedTokenId) {
      s.lastEvent = { type: 'captured', playerId, tokenId, capturedTokenId };
    } else if (!s.lastEvent || s.lastEvent.type !== 'stacked') {
      s.lastEvent = { type: 'moved', playerId, tokenId, from, to: dest };
    }

    const extraRoll =
      (dice === 6  && this.rules.sixGrantsExtraRoll)      ||
      (captured    && this.rules.captureGrantsExtraRoll)   ||
      (token.finished && this.rules.finishGrantsExtraRoll);

    s.dice          = null;
    s.rolled        = false;
    s.movableTokens = [];

    if (!s.gameOver && !extraRoll) this.nextTurn();

    return this.getState();
  }

  /**
   * Remove a player entirely (AFK forfeit) — unlike checkPlayerFinished,
   * they get no rank and never enter winners; they're just gone. Splices
   * them out of `players` so currentTurn's index math stays correct for
   * everyone after them, and — since only the current player can ever be
   * AFK'd (see afk-timers.ts) — clears the in-progress roll and skips any
   * already-finished player, exactly like nextTurn() does.
   */
  removePlayer(playerId: string): void {
    const s = this.state;
    const idx = s.players.findIndex(p => p.id === playerId);
    if (idx === -1) return;

    const wasCurrent = idx === s.currentTurn;
    s.players.splice(idx, 1);
    if (s.players.length === 0) return;

    if (!wasCurrent) {
      if (idx < s.currentTurn) s.currentTurn -= 1;
      return;
    }

    s.dice             = null;
    s.rolled           = false;
    s.movableTokens    = [];
    s.consecutiveSixes = 0;

    const n = s.players.length;
    s.currentTurn = idx % n; // the next player slid into the removed seat
    let attempts = 0;
    while (s.players[s.currentTurn].tokens.every(t => t.finished) && attempts < n) {
      s.currentTurn = (s.currentTurn + 1) % n;
      attempts++;
    }
  }

  // ── Private ───────────────────────────────────────────────────────────────

  private rollValue(): number {
    return Math.floor(Math.random() * 6) + 1;
  }

  /**
   * Evaluate all 6 possible dice values against the REAL current board
   * (this engine has full state — every token's real position, unlike the
   * external bot, which only ever sees {id, position}) and pick whichever
   * is best for `player`. Never picks a value that would be wasted (no
   * movable token, or a 6 that would trigger the maxConsecutiveSixes
   * forfeit) — those aren't "favorable" by any definition, biasing toward
   * one would be self-defeating. Falls back to a plain random roll if
   * genuinely nothing is usable (rare — e.g. every token boxed in).
   */
  private pickFavorableDice(player: LudoPlayerState): number {
    const s = this.state;
    const scored: { d: number; score: number }[] = [];

    for (let d = 1; d <= 6; d++) {
      // A 6 that would be the maxConsecutiveSixes-th in a row forfeits the
      // WHOLE turn (see rollDice) — the opposite of favorable, so it's
      // never a candidate regardless of what it would otherwise let move.
      if (d === 6 && s.consecutiveSixes + 1 >= this.rules.maxConsecutiveSixes) continue;
      const sixesSoFar = d === 6 ? s.consecutiveSixes + 1 : s.consecutiveSixes;

      let usable = false;
      let best   = 0;

      for (const token of player.tokens) {
        if (token.finished) continue;
        const dest = landingPosition(token, d, this.rules, sixesSoFar);
        if (dest === -2) continue;
        if (isBlockedByOpponent(dest, token.color, s.players, this.rules)) continue;
        if (isPathBlocked(token, dest, s.players, this.rules)) continue;

        let tokenScore = 0;
        if (token.position === -1) tokenScore += 400;   // exits base
        if (dest === FINISHED)     tokenScore += 300;   // finishes outright
        if (dest >= 0 && dest < BOARD_SIZE && !isEffectivelySafe(dest, player, this.rules)) {
          const captures = s.players.some(o => o.id !== player.id && o.tokens.some(t => !t.finished && t.position === dest));
          if (captures) tokenScore += 500;              // captures an opponent
        }

        if (!usable || tokenScore > best) best = tokenScore;
        usable = true;
      }

      if (!usable) continue; // this value would move nothing — never bias toward a wasted roll
      if (d === 6 && this.rules.sixGrantsExtraRoll) best += 100;
      best += d * 0.1; // tiny tie-break toward larger forward progress
      scored.push({ d, score: best });
    }

    if (scored.length === 0) return this.rollValue(); // nothing usable at all — nothing to bias toward
    const bestScore = Math.max(...scored.map(x => x.score));
    const bestDice  = scored.filter(x => x.score === bestScore).map(x => x.d);
    return bestDice[Math.floor(Math.random() * bestDice.length)];
  }

  private computeMovable(player: LudoPlayerState, dice: number): string[] {
    const s = this.state;
    return player.tokens
      .filter(t => !t.finished)
      .filter(t => {
        const dest = landingPosition(t, dice, this.rules, s.consecutiveSixes);
        if (dest === -2) return false;
        // Fix 4: exclude tokens whose destination or path is blocked
        if (isBlockedByOpponent(dest, t.color, s.players, this.rules)) return false;
        if (isPathBlocked(t, dest, s.players, this.rules)) return false;
        return true;
      })
      .map(t => t.id);
  }

  private checkPlayerFinished(player: LudoPlayerState): void {
    if (!player.tokens.every(t => t.finished)) return;
    this.finishedCount++;
    player.rank = this.finishedCount;
    this.state.winners.push(player.id);

    const remaining = this.state.players.filter(p => !p.tokens.every(t => t.finished));
    if (remaining.length <= 1) {
      if (remaining.length === 1) {
        remaining[0].rank = this.finishedCount + 1;
        this.state.winners.push(remaining[0].id);
      }
      this.state.gameOver = true;
    }
  }

  private nextTurn(): void {
    const s = this.state;
    const n = s.players.length;
    let next     = (s.currentTurn + 1) % n;
    let attempts = 0;
    while (s.players[next].tokens.every(t => t.finished) && attempts < n) {
      next = (next + 1) % n;
      attempts++;
    }
    s.currentTurn = next;
  }
}