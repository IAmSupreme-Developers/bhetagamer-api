/**
 * actions.ts: how the socket handlers drive @beta-gamer/ludo.
 *
 * The room's `gameState` (the wire state this server has always sent and persisted) is the ONLY state:
 * every action validates it with fromWire, calls the package, and turns the result back into the wire shape
 * with toWire. Nothing here keeps state, so gameData stays plain JSON and needs no reviving after a Redis
 * restore. All rules (legal moves, captures, stacks, turn order, ranks) come from the package, so the
 * Expo app and any other client, which import the same package, cannot disagree with the server.
 *
 * Error strings are the ones this server has always sent ('Not your turn', ...).
 */

import {
  LEGACY_ERROR_TEXT,
  RULES_VERSION,
  applyMove,
  buildMatchRecord,
  applyRoll,
  fromWire,
  initialState,
  removePlayer as removePlayerFromState,
  resolveRules,
  toWire,
} from '@beta-gamer/ludo';
import type { LudoAction as RecordAction, LudoRejection, LudoRules as PackageRules, LudoState, LudoWireState } from '@beta-gamer/ludo';
import { LudoRules, LudoColor, LUDO_RULES } from './rules';
import { BotBiasMap } from '../shared/bot-bias';
import { chooseDie } from './dice';

/** The wire state: the package state plus the derived movableTokens and lastEvent. */
export type LudoGameState = LudoWireState;
export type ActionResult = { ok: true; state: LudoGameState } | { ok: false; error: string };

const INVALID_STATE = 'Invalid game state';

/** The server's LudoRules also carries the animation timings and types boardSize as `number`; the package
 *  keeps only the rules it knows and pins boardSize/homeStraightLen (52 and 5). */
const packageRules = (rules: LudoRules): PackageRules => resolveRules(rules as Partial<PackageRules>);

const legacy = (reason: LudoRejection): string =>
  reason === 'bad_dice' ? 'Invalid dice' : LEGACY_ERROR_TEXT[reason];

function parse(wire: LudoGameState): { ok: true; state: LudoState } | { ok: false } {
  const parsed = fromWire(wire);
  if (!parsed.ok) {
    console.error(`[ludo] stored game state is invalid (${parsed.reason})`);
    return { ok: false };
  }
  return { ok: true, state: parsed.state };
}

/** The state of a brand-new game. */
export function startState(playerIds: string[], colors: LudoColor[] | undefined, rules: LudoRules): LudoGameState {
  const pk = packageRules(rules);
  return toWire(initialState(playerIds, colors, pk), { rules: pk });
}

/** A player rolls. The server picks the die (dice.ts); an invalid roll is rejected before any randomness is drawn. */
export function rollAction(wire: LudoGameState, playerId: string, rules: LudoRules, botBias: BotBiasMap): ActionResult {
  const pk = packageRules(rules);
  const p = parse(wire);
  if (!p.ok) return { ok: false, error: INVALID_STATE };
  // Probe first so a rejected roll consumes no Math.random (as before). The rejection reasons do not depend on the die.
  const probe = applyRoll(p.state, { playerId, dice: 1 }, pk);
  if (!probe.ok) return { ok: false, error: legacy(probe.reason) };
  const dice = chooseDie(p.state, playerId, pk, botBias);
  const r = applyRoll(p.state, { playerId, dice }, pk);
  if (!r.ok) return { ok: false, error: legacy(r.reason) }; // unreachable: the probe already passed
  return { ok: true, state: toWire(r.state, { events: r.events, rules: pk }) };
}

/** A player moves a token with the pending die. */
export function moveAction(wire: LudoGameState, playerId: string, tokenId: string, rules: LudoRules): ActionResult {
  const pk = packageRules(rules);
  const p = parse(wire);
  if (!p.ok) return { ok: false, error: INVALID_STATE };
  const r = applyMove(p.state, { playerId, tokenId }, pk);
  if (!r.ok) return { ok: false, error: legacy(r.reason) };
  return { ok: true, state: toWire(r.state, { events: r.events, rules: pk }) };
}

/** Remove a player (AFK forfeit). `lastEvent` stays what it was. */
export function removeAction(wire: LudoGameState, playerId: string, rules: LudoRules): ActionResult {
  const pk = packageRules(rules);
  const p = parse(wire);
  if (!p.ok) return { ok: false, error: INVALID_STATE };
  const next = removePlayerFromState(p.state, playerId);
  return { ok: true, state: toWire(next, { events: wire.lastEvent ? [{ ...wire.lastEvent }] : [], rules: pk }) };
}

/**
 * Redis rehydrate migration. Rooms persisted by the previous version kept a serialized engine object in
 * gameData (`engine`: rules, state, finishedCount, botBias). gameState was always kept in sync with it, so all
 * that is worth keeping is the rules the room started with; the rest is dropped. A no-op for current rooms.
 */
export function migrateLegacyGameData(gd: { engine?: { rules?: LudoRules }; rules?: LudoRules }): void {
  if (!gd.engine) return;
  if (!gd.rules && gd.engine.rules) gd.rules = gd.engine.rules;
  delete gd.engine;
}

/** What a room keeps so the match can be recorded: who sat down (in seat order, with colours) and every roll, move and removal. */
export interface MatchLog {
  setup?: { players: string[]; colors: LudoColor[] };
  actions?: RecordAction[];
}

/**
 * What the tenant is sent when a match ends: every action in order (`moves`), how the match started (`setup`), the final state
 * (`snapshot`) and the rules version, built by the rules package by replaying the actions so the two always agree. If the room has
 * no log (it started before the log existed) or the log is not a legal game, falls back to what the room holds.
 */
export function matchRecordOf(gd: MatchLog & { gameState: LudoGameState; rules?: LudoRules }): Record<string, unknown> {
  if (gd.setup && gd.actions) {
    const built = buildMatchRecord({ players: gd.setup.players, colors: gd.setup.colors, rules: packageRules(gd.rules ?? LUDO_RULES) }, gd.actions);
    if (built.ok) return { moves: built.record.moves, setup: built.record.setup, snapshot: built.record.snapshot, rulesVersion: built.record.rulesVersion };
    console.error(`[ludo] the stored actions are not a legal game (${built.reason} at action ${built.at}); sending the room's own state`);
  }
  const parsed = fromWire(gd.gameState);
  return { moves: gd.actions ?? [], ...(gd.setup ? { setup: gd.setup } : {}), snapshot: parsed.ok ? parsed.state : gd.gameState, rulesVersion: RULES_VERSION };
}
