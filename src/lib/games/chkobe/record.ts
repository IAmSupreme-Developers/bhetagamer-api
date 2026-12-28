/**
 * The match record of a Chkobe game, from what happened at the table. Only public facts are kept (cards played, how many cards were
 * drawn, check calls, leavers, the table right after the deal): never a hand and never the deck, which stay in ChkobeEngine.
 * The rules package replays them (buildMatchRecord), so the record always agrees with the rules.
 */
import { buildMatchRecord, RULES_VERSION } from '@beta-gamer/chkobe';
import type { ChkobeAction, ChkobeMatchSetup, ChkobeTable } from '@beta-gamer/chkobe';
import type { ChkobeEngine } from './ChkobeEngine';
import { CHKOBE_RULES } from './rules';

/** What a room keeps so the match can be recorded. */
export interface MatchLog {
  setup?: ChkobeMatchSetup;
  actions?: ChkobeAction[];
}

/** The public table of a game right now: what the server broadcasts as `publicState`, without any hand. */
export function publicTableOf(engine: ChkobeEngine): ChkobeTable {
  const s = engine.getPublicState();
  return JSON.parse(JSON.stringify({
    discardPile: s.discardPile, deckCount: s.deckCount, currentTurn: s.currentTurn, activeSuit: s.activeSuit,
    pendingPickup: s.pendingPickup, finishedPlayers: s.finishedPlayers, gameOver: s.gameOver, winners: s.winners,
    players: s.players.map((p) => ({ id: p.id, handCount: p.handCount, declaredCheck: p.declaredCheck, position: p.position })),
  }));
}

/** The setup stored with a new room: the public table right after the deal, the teams, and the rules. */
export function setupOf(engine: ChkobeEngine, groups: string[][]): ChkobeMatchSetup {
  return { table: publicTableOf(engine), groups: JSON.parse(JSON.stringify(groups)), rules: JSON.parse(JSON.stringify(CHKOBE_RULES)) };
}

/** Adds one action to a room's log (a room started before the log existed has none, and simply stays without a record). */
export function logAction(gd: MatchLog, action: ChkobeAction): void {
  if (gd.actions) gd.actions.push(action);
}

/**
 * What the tenant is sent when a match ends: every public action in order (`moves`), how it started (`setup`), the public table
 * at the end (`snapshot`) and the rules version, built by the package by replaying the actions. If the room has no log (it started
 * before the log existed), the log is not a legal game, or the rules are `weighted_score` (a record cannot be replayed without
 * every hand), it falls back to the public table the room holds.
 */
export function matchRecordOf(gd: MatchLog & { engine: ChkobeEngine }): Record<string, unknown> {
  if (gd.setup && gd.actions) {
    const built = buildMatchRecord(gd.setup, gd.actions);
    if (built.ok) return { moves: built.record.moves, setup: built.record.setup, snapshot: built.record.snapshot, rulesVersion: built.record.rulesVersion };
    console.error(`[chkobe] the stored actions are not a replayable game (${built.reason} at action ${built.at}); sending the room's public table`);
  }
  const table = typeof gd.engine?.getPublicState === 'function' ? publicTableOf(gd.engine) : undefined;
  return { moves: gd.actions ?? [], ...(gd.setup ? { setup: gd.setup } : {}), ...(table ? { snapshot: { table } } : {}), rulesVersion: RULES_VERSION };
}
