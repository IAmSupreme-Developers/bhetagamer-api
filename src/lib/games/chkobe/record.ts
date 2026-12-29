/**
 * The match record of a Chkobe game, from what happened at the table. Only public facts are kept (cards played, how many cards were
 * drawn, check calls, leavers, the table right after the deal): never a hand and never the deck, which stay in ChkobeEngine.
 * The rules package replays them (buildMatchRecord), so the record always agrees with the rules.
 *
 * Next to it the room keeps the cards that were kept secret while the match was on (`hidden`: what each player was dealt and every card they
 * drew). They are sent to the tenant only once the match has ended, as `reveal` in the same record, so a game review can say what a player
 * could have played. They are never sent to the table: nothing in this file is read by a socket handler except through matchRecordOf.
 */
import { buildMatchRecord, RULES_VERSION, verifyReveal } from '@beta-gamer/chkobe';
import type { Card, ChkobeAction, ChkobeMatchSetup, ChkobeReveal, ChkobeTable } from '@beta-gamer/chkobe';
import type { ChkobeEngine } from './ChkobeEngine';
import { CHKOBE_RULES } from './rules';

/** What a room keeps so the match can be recorded. */
export interface MatchLog {
  setup?: ChkobeMatchSetup;
  actions?: ChkobeAction[];
  /** The secret cards of the match so far (see the note at the top). Server only. */
  hidden?: ChkobeReveal;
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

/** The cards each player was dealt, taken right after the deal (the room's `hidden` starts from this). */
export function hiddenOf(engine: ChkobeEngine): ChkobeReveal {
  const dealt: Record<string, Card[]> = {};
  for (const p of engine.getState().players) dealt[p.id] = p.hand.map((c) => ({ ...c }));
  return { dealt, drawn: [] };
}

/**
 * Adds one action to a room's log (a room started before the log existed has none, and simply stays without a record).
 * For a `draw` or `penalty`, pass the cards that were taken from the deck: they go to the room's `hidden` cards, tied to this action.
 */
export function logAction(gd: MatchLog, action: ChkobeAction, cards?: ReadonlyArray<Card>): void {
  if (!gd.actions) return;
  if (cards && gd.hidden && (action.type === 'draw' || action.type === 'penalty')) {
    gd.hidden.drawn.push({ at: gd.actions.length, playerId: action.playerId, cards: cards.map((c) => ({ ...c })) });
  }
  gd.actions.push(action);
}

/**
 * What the tenant is sent when a match ends: every public action in order (`moves`), how it started (`setup`), the public table
 * at the end (`snapshot`) and the rules version, built by the package by replaying the actions. If the room has no log (it started
 * before the log existed), the log is not a legal game, or the rules are `weighted_score` (a record cannot be replayed without
 * every hand), it falls back to the public table the room holds.
 *
 * `reveal` (the secret cards, see the top of this file) is added when the room kept them and they agree with the record (the package checks that
 * every card played was in the hand it was dealt or drew); otherwise the record is sent without it, and that match cannot be reviewed.
 */
export function matchRecordOf(gd: MatchLog & { engine: ChkobeEngine }): Record<string, unknown> {
  if (gd.setup && gd.actions) {
    const built = buildMatchRecord(gd.setup, gd.actions);
    if (built.ok) {
      const out: Record<string, unknown> = { moves: built.record.moves, setup: built.record.setup, snapshot: built.record.snapshot, rulesVersion: built.record.rulesVersion };
      if (gd.hidden) {
        const checked = verifyReveal(built.record, gd.hidden);
        if (checked.ok) out.reveal = JSON.parse(JSON.stringify(gd.hidden));
        else console.error(`[chkobe] the kept cards do not fit the record (${checked.reason} at action ${checked.at}); sending the record without them`);
      }
      return out;
    }
    console.error(`[chkobe] the stored actions are not a replayable game (${built.reason} at action ${built.at}); sending the room's public table`);
  }
  const table = typeof gd.engine?.getPublicState === 'function' ? publicTableOf(gd.engine) : undefined;
  return { moves: gd.actions ?? [], ...(gd.setup ? { setup: gd.setup } : {}), ...(table ? { snapshot: { table } } : {}), rulesVersion: RULES_VERSION };
}
