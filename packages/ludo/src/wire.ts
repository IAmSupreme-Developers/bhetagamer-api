import { FINISHED, LUDO_COLORS } from './constants';
import { legalTokenMoves } from './movement';
import { LUDO_RULES } from './rules';
import type {
  LudoColor,
  LudoEvent,
  LudoLegacyEvent,
  LudoPlayerState,
  LudoRejection,
  LudoRules,
  LudoState,
  LudoWireState,
} from './types';

/**
 * The exact strings the original engine returned for each rejection. The
 * server adapter must keep emitting these (old apps read them).
 * `bad_dice` has no legacy string: the original never validated dice.
 */
export const LEGACY_ERROR_TEXT: Readonly<Record<Exclude<LudoRejection, 'bad_dice'>, string>> = {
  game_over: 'Game is over',
  not_your_turn: 'Not your turn',
  already_rolled: 'Already rolled',
  roll_first: 'Roll first',
  token_cannot_move: 'Token cannot move',
};

/**
 * lastEvent as the original engine reported it, derived from an ordered
 * events array. Precedence after a move: finished > captured > stacked > moved.
 * When several tokens were captured, the LAST one is named (Q6). After a roll
 * the rolled event wins. turn_passed is never reported. Returns undefined
 * when there is nothing to report.
 */
function deriveLastEvent(events: LudoEvent[] | undefined): LudoLegacyEvent | undefined {
  if (!events || events.length === 0) return undefined;
  let finished: LudoLegacyEvent | undefined;
  let captured: LudoLegacyEvent | undefined;
  let stacked: LudoLegacyEvent | undefined;
  let moved: LudoLegacyEvent | undefined;
  let rolled: LudoLegacyEvent | undefined;
  for (const e of events) {
    if (e.type === 'finished') finished = e;
    else if (e.type === 'captured') captured = e; // keeps the last one
    else if (e.type === 'stacked') stacked = e;
    else if (e.type === 'moved') moved = e;
    else if (e.type === 'rolled') rolled = e;
  }
  const pick = finished || captured || stacked || moved || rolled;
  return pick ? ({ ...pick } as LudoLegacyEvent) : undefined;
}

/**
 * Canonical state -> the shape the server sends today.
 * Adds movableTokens (derived from the state; empty when no die is pending)
 * and lastEvent (derived from `opts.events`; key absent when there is none).
 * `rank` is omitted when unset. Never aliases the input.
 */
export function toWire(state: LudoState, opts: { events?: LudoEvent[]; rules?: LudoRules } = {}): LudoWireState {
  const out: LudoWireState = {
    players: state.players.map(p => {
      const q: LudoPlayerState = {
        id: p.id,
        color: p.color,
        tokens: p.tokens.map(t => ({ id: t.id, color: t.color, index: t.index, position: t.position, finished: t.finished })),
      };
      if (p.rank !== undefined) q.rank = p.rank;
      return q;
    }),
    currentTurn: state.currentTurn,
    dice: state.dice,
    rolled: state.rolled,
    consecutiveSixes: state.consecutiveSixes,
    movableTokens: legalTokenMoves(state, opts.rules || LUDO_RULES),
    gameOver: state.gameOver,
    winners: state.winners.slice(),
  };
  const last = deriveLastEvent(opts.events);
  if (last) out.lastEvent = last;
  return out;
}

// ── fromWire ────────────────────────────────────────────────────────────────

type FromWire = { ok: true; state: LudoState } | { ok: false; reason: string };

const MAX_TOKENS_PER_PLAYER = 16;

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}
const fail = (reason: string): FromWire => ({ ok: false, reason });

/**
 * Validate an untrusted wire state (from a socket, Redis, a replay file) and
 * return the canonical state. movableTokens and lastEvent are stripped and
 * never trusted; unknown extra keys are dropped. Returns a fresh object, so
 * the result never aliases `raw`.
 *
 * Besides shape it enforces only invariants the original engine always keeps:
 * token id is `${color}_${index}` with the player's colour, position is an
 * integer -1..57, `finished` is exactly (position === 57), `rolled` is exactly
 * (dice !== null), colours, player ids and ranks are unique. `winners` is NOT
 * required to be a subset of `players`: a player who finished can still be
 * removed later (AFK), and the original leaves winners untouched.
 */
export function fromWire(raw: unknown): FromWire {
  if (!isObj(raw)) return fail('not_object');

  const rp = raw.players;
  if (!Array.isArray(rp) || rp.length < 1 || rp.length > LUDO_COLORS.length) return fail('bad_players');

  const players: LudoPlayerState[] = [];
  const ids: string[] = [];
  const colors: string[] = [];
  const ranks: number[] = [];
  let tokenCount = -1;

  for (let i = 0; i < rp.length; i++) {
    const p = rp[i];
    if (!isObj(p)) return fail('bad_players');
    if (typeof p.id !== 'string' || p.id.length === 0) return fail('bad_player_id');
    if (ids.indexOf(p.id) !== -1) return fail('duplicate_player_id');
    if (typeof p.color !== 'string' || (LUDO_COLORS as readonly string[]).indexOf(p.color) === -1) return fail('bad_color');
    if (colors.indexOf(p.color) !== -1) return fail('duplicate_color');
    const color = p.color as LudoColor;

    const rt = p.tokens;
    if (!Array.isArray(rt) || rt.length < 1 || rt.length > MAX_TOKENS_PER_PLAYER) return fail('bad_tokens');
    if (tokenCount === -1) tokenCount = rt.length;
    else if (rt.length !== tokenCount) return fail('bad_tokens');

    const tokens: LudoPlayerState['tokens'] = [];
    for (let j = 0; j < rt.length; j++) {
      const t = rt[j];
      if (!isObj(t)) return fail('bad_tokens');
      if (t.color !== color) return fail('bad_token_color');
      if (t.index !== j || t.id !== `${color}_${j}`) return fail('bad_token_id');
      if (!isInt(t.position) || t.position < -1 || t.position > FINISHED) return fail('bad_position');
      if (typeof t.finished !== 'boolean') return fail('bad_finished');
      if (t.finished !== (t.position === FINISHED)) return fail('finished_mismatch');
      tokens.push({ id: t.id as string, color, index: j, position: t.position, finished: t.finished });
    }

    const player: LudoPlayerState = { id: p.id, color, tokens };
    if (p.rank !== undefined) {
      if (!isInt(p.rank) || p.rank < 1) return fail('bad_rank');
      if (ranks.indexOf(p.rank) !== -1) return fail('duplicate_rank');
      ranks.push(p.rank);
      player.rank = p.rank;
    }
    ids.push(p.id);
    colors.push(p.color);
    players.push(player);
  }

  if (!isInt(raw.currentTurn) || raw.currentTurn < 0 || raw.currentTurn >= players.length) return fail('bad_current_turn');

  const dice = raw.dice;
  if (dice !== null && (!isInt(dice) || dice < 1 || dice > 6)) return fail('bad_dice');
  if (typeof raw.rolled !== 'boolean') return fail('bad_rolled');
  if (raw.rolled !== (dice !== null)) return fail('dice_rolled_mismatch');

  if (!isInt(raw.consecutiveSixes) || raw.consecutiveSixes < 0) return fail('bad_consecutive_sixes');
  if (typeof raw.gameOver !== 'boolean') return fail('bad_game_over');

  const rw = raw.winners;
  if (!Array.isArray(rw)) return fail('bad_winners');
  const winners: string[] = [];
  for (const w of rw) {
    if (typeof w !== 'string' || winners.indexOf(w) !== -1) return fail('bad_winners');
    winners.push(w);
  }

  return {
    ok: true,
    state: {
      players,
      currentTurn: raw.currentTurn,
      dice: dice as number | null,
      rolled: raw.rolled,
      consecutiveSixes: raw.consecutiveSixes,
      gameOver: raw.gameOver,
      winners,
    },
  };
}
