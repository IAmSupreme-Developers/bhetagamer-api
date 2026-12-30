import { FINISHED, LUDO_COLORS, RING_SIZE } from './constants';
import { LUDO_RULES } from './rules';
import { isEffectivelySafe, landingPosition, legalTokenMoves, stackSize } from './movement';
import type {
  Applied,
  LudoColor,
  LudoEvent,
  LudoMove,
  LudoPlayerState,
  LudoRules,
  LudoRoll,
  LudoState,
  LudoStatus,
} from './types';

/** Hand-written deep copy (no structuredClone: Hermes support varies). */
export function cloneState(s: LudoState): LudoState {
  return {
    players: s.players.map(p => {
      const out: LudoPlayerState = {
        id: p.id,
        color: p.color,
        tokens: p.tokens.map(t => ({ id: t.id, color: t.color, index: t.index, position: t.position, finished: t.finished })),
      };
      if (p.rank !== undefined) out.rank = p.rank;
      return out;
    }),
    currentTurn: s.currentTurn,
    dice: s.dice,
    rolled: s.rolled,
    consecutiveSixes: s.consecutiveSixes,
    gameOver: s.gameOver,
    winners: s.winners.slice(),
  };
}

/**
 * Fresh game. `colors` defaults to the first playerIds.length of LUDO_COLORS.
 * Throws RangeError for zero players, more players than colours, or fewer
 * colours than players.
 */
export function initialState(playerIds: string[], colors?: LudoColor[], rules: LudoRules = LUDO_RULES): LudoState {
  if (playerIds.length === 0) throw new RangeError('Ludo needs at least one player');
  if (playerIds.length > LUDO_COLORS.length) throw new RangeError(`Ludo supports at most ${LUDO_COLORS.length} players`);
  const cols: LudoColor[] = colors ? colors.slice() : LUDO_COLORS.slice(0, playerIds.length);
  if (cols.length < playerIds.length) throw new RangeError('Need one colour per player');
  return {
    players: playerIds.map((id, i) => ({
      id,
      color: cols[i],
      tokens: Array.from({ length: rules.tokensPerPlayer }, (_, j) => ({
        id: `${cols[i]}_${j}`,
        color: cols[i],
        index: j,
        position: -1,
        finished: false,
      })),
    })),
    currentTurn: 0,
    dice: null,
    rolled: false,
    consecutiveSixes: 0,
    gameOver: false,
    winners: [],
  };
}

const allFinished = (p: LudoPlayerState): boolean => p.tokens.every(t => t.finished);

/** Mutates `s` (always a private clone). Skips finished players, at most n tries. */
function nextTurn(s: LudoState): void {
  const n = s.players.length;
  let next = (s.currentTurn + 1) % n;
  let attempts = 0;
  while (allFinished(s.players[next]) && attempts < n) {
    next = (next + 1) % n;
    attempts++;
  }
  s.currentTurn = next;
}

function checkPlayerFinished(s: LudoState, player: LudoPlayerState, rules: LudoRules): void {
  if (!allFinished(player)) return;
  // Q10: the next rank is derived from the state (highest rank so far + 1).
  let top = 0;
  for (const p of s.players) if (p.rank !== undefined && p.rank > top) top = p.rank;
  const count = top + 1;
  player.rank = count;
  s.winners.push(player.id);
  const remaining = s.players.filter(p => !allFinished(p));
  if (remaining.length <= 1) {
    if (remaining.length === 1) {
      remaining[0].rank = count + 1;
      s.winners.push(remaining[0].id);
    }
    s.gameOver = true;
  } else if (rules.placesPaid !== undefined && count >= rules.placesPaid) {
    // The places that matter are decided: the match ends here and the players still playing get no rank.
    s.gameOver = true;
  }
}

/** Apply a roll that the caller supplies. Never rolls dice itself. */
export function applyRoll(state: LudoState, roll: LudoRoll, rules: LudoRules = LUDO_RULES): Applied {
  if (state.gameOver) return { ok: false, reason: 'game_over' };
  const current = state.players[state.currentTurn];
  if (!current || current.id !== roll.playerId) return { ok: false, reason: 'not_your_turn' };
  if (state.rolled) return { ok: false, reason: 'already_rolled' };
  const dice = roll.dice;
  if (typeof dice !== 'number' || !Number.isInteger(dice) || dice < 1 || dice > 6) return { ok: false, reason: 'bad_dice' };

  const s = cloneState(state);
  const events: LudoEvent[] = [{ type: 'rolled', playerId: roll.playerId, dice }];
  s.dice = dice;
  s.rolled = true;

  if (dice === 6) {
    s.consecutiveSixes += 1;
    if (s.consecutiveSixes >= rules.maxConsecutiveSixes) {
      const from = s.currentTurn;
      s.consecutiveSixes = 0;
      s.dice = null;
      s.rolled = false;
      nextTurn(s);
      events.push({ type: 'turn_passed', from, to: s.currentTurn, reason: 'three_sixes' });
      return { ok: true, state: s, events };
    }
  } else {
    s.consecutiveSixes = 0;
  }

  if (legalTokenMoves(s, rules).length === 0) {
    const from = s.currentTurn;
    s.dice = null;
    s.rolled = false;
    // Q1: consecutiveSixes is deliberately NOT reset here (parity with the original).
    nextTurn(s);
    events.push({ type: 'turn_passed', from, to: s.currentTurn, reason: 'no_moves' });
  }
  return { ok: true, state: s, events };
}

/** Move a token with the pending die. */
export function applyMove(state: LudoState, move: LudoMove, rules: LudoRules = LUDO_RULES): Applied {
  if (state.gameOver) return { ok: false, reason: 'game_over' };
  const current = state.players[state.currentTurn];
  if (!current || current.id !== move.playerId) return { ok: false, reason: 'not_your_turn' };
  if (state.dice === null) return { ok: false, reason: 'roll_first' };
  if (legalTokenMoves(state, rules).indexOf(move.tokenId) === -1) return { ok: false, reason: 'token_cannot_move' };

  const s = cloneState(state);
  const dice = s.dice as number;
  const player = s.players[s.currentTurn];
  const token = player.tokens.find(t => t.id === move.tokenId)!;
  const from = token.position;
  const dest = landingPosition(token, dice, rules, s.consecutiveSixes);

  token.position = dest;
  token.finished = dest === FINISHED;

  // Capture safety is judged AFTER the token moved, with the mover's own stack (Q7).
  const capturedIds: string[] = [];
  if (dest >= 0 && dest < RING_SIZE && !isEffectivelySafe(dest, player, rules)) {
    for (const other of s.players) {
      if (other.id === player.id) continue;
      for (const ot of other.tokens) {
        if (ot.position === dest && !ot.finished) {
          ot.position = -1;
          capturedIds.push(ot.id);
        }
      }
    }
  }

  const events: LudoEvent[] = [{ type: 'moved', playerId: player.id, tokenId: token.id, from, to: dest }];
  if (rules.stackActivatesSafeZone && dest >= 0 && dest < RING_SIZE) {
    const sz = stackSize(player, dest);
    if (sz >= 2) events.push({ type: 'stacked', playerId: player.id, tokenId: token.id, position: dest, stackSize: sz });
  }
  for (const id of capturedIds) events.push({ type: 'captured', playerId: player.id, tokenId: token.id, capturedTokenId: id });
  if (token.finished) {
    events.push({ type: 'finished', playerId: player.id, tokenId: token.id });
    checkPlayerFinished(s, player, rules);
  }

  const extraRoll =
    (dice === 6 && rules.sixGrantsExtraRoll) ||
    (capturedIds.length > 0 && rules.captureGrantsExtraRoll) ||
    (token.finished && rules.finishGrantsExtraRoll);

  s.dice = null;
  s.rolled = false;
  if (!s.gameOver && !extraRoll) {
    const fromTurn = s.currentTurn;
    nextTurn(s);
    events.push({ type: 'turn_passed', from: fromTurn, to: s.currentTurn, reason: 'move_done' });
  }
  return { ok: true, state: s, events };
}

/**
 * Remove a player (AFK forfeit): no rank, never in winners. No-op (a copy)
 * when the player is absent. Does not set gameOver.
 */
export function removePlayer(state: LudoState, playerId: string): LudoState {
  const s = cloneState(state);
  const idx = s.players.findIndex(p => p.id === playerId);
  if (idx === -1) return s;
  const wasCurrent = idx === s.currentTurn;
  s.players.splice(idx, 1);
  if (s.players.length === 0) return s;
  if (!wasCurrent) {
    if (idx < s.currentTurn) s.currentTurn -= 1;
    return s; // dice and rolled untouched
  }
  s.dice = null;
  s.rolled = false;
  s.consecutiveSixes = 0;
  const n = s.players.length;
  s.currentTurn = idx % n; // the next player slid into the removed seat
  let attempts = 0;
  while (allFinished(s.players[s.currentTurn]) && attempts < n) {
    s.currentTurn = (s.currentTurn + 1) % n;
    attempts++;
  }
  return s;
}

export function status(state: LudoState): LudoStatus {
  if (!state.gameOver) return { over: false };
  return { over: true, winner: state.winners[0], winners: state.winners.slice(), reason: 'game_over' };
}
