import { CHKOBE_RULES } from './rules';
import type { ChkobeRules } from './rules';
import { applyDraw, applyPenalty, applyPlay, canPlay, cloneTable, declareCheck, drawPlan, legalPlays, removePlayer } from './game';
import type {
  Card, CheckResult, ChkobeTable, DrawOptions, DrawPlan, DrawResult, Play, PlayOptions, PlayResult,
} from './types';

/** Shape check for a table that came from the network (the server's `publicState`). Does not check the rules. */
export function isChkobeTable(value: unknown): value is ChkobeTable {
  if (typeof value !== 'object' || value === null) return false;
  const t = value as Record<string, unknown>;
  if (!Array.isArray(t.discardPile) || t.discardPile.length === 0) return false;
  if (!t.discardPile.every((c) => typeof c === 'object' && c !== null && typeof (c as Card).id === 'string' && typeof (c as Card).rank === 'string')) return false;
  if (typeof t.deckCount !== 'number' || !Number.isInteger(t.currentTurn) || typeof t.gameOver !== 'boolean') return false;
  if (!Array.isArray(t.players) || !Array.isArray(t.finishedPlayers) || !Array.isArray(t.winners)) return false;
  return t.players.every(
    (p) => typeof p === 'object' && p !== null && typeof (p as { id?: unknown }).id === 'string'
      && Number.isInteger((p as { handCount?: unknown }).handCount) && typeof (p as { declaredCheck?: unknown }).declaredCheck === 'boolean',
  );
}

/**
 * A thin, chess.js-style wrapper around the pure functions for one table. It only holds the public table:
 * never store it in game state or send it over a socket (use state() for that).
 */
export class Chkobe {
  private current: ChkobeTable;
  private teams: string[][];
  private readonly rules: ChkobeRules;

  constructor(table: ChkobeTable, opts: { rules?: ChkobeRules; groups?: string[][] } = {}) {
    if (!isChkobeTable(table)) throw new TypeError('Invalid chkobe table');
    this.current = cloneTable(table);
    this.rules = opts.rules ?? CHKOBE_RULES;
    this.teams = (opts.groups ?? this.current.players.map((p) => [p.id])).map((g) => g.slice());
  }

  /** A plain-JSON copy of the public table. */
  state(): ChkobeTable {
    return cloneTable(this.current);
  }

  isGameOver(): boolean {
    return this.current.gameOver;
  }

  /** The id of whoever moves next. */
  turnPlayerId(): string | undefined {
    return this.current.players[this.current.currentTurn]?.id;
  }

  canPlay(card: Card, playerId: string): boolean {
    return canPlay(this.current, card, playerId, this.rules);
  }

  legalPlays(hand: readonly Card[], playerId: string): Card[] {
    return legalPlays(this.current, hand, playerId, this.rules);
  }

  /** Play a card; updates the table on success. */
  play(play: Play, hands?: PlayOptions['hands']): PlayResult {
    const result = applyPlay(this.current, play, this.rules, { groups: this.teams, hands });
    if (result.ok) this.current = result.table;
    return result;
  }

  drawPlan(playerId: string): DrawPlan {
    return drawPlan(this.current, playerId, this.rules);
  }

  /** Record that the player drew `drawn` cards (which cards is the server's secret); updates the table on success. */
  draw(playerId: string, drawn: number, options?: DrawOptions): DrawResult {
    const result = applyDraw(this.current, playerId, drawn, this.rules, options);
    if (result.ok) this.current = result.table;
    return result;
  }

  /** Record the "check" penalty draw; updates the table on success. */
  penalty(playerId: string, drawn: number, options?: DrawOptions): DrawResult {
    const result = applyPenalty(this.current, playerId, drawn, options);
    if (result.ok) this.current = result.table;
    return result;
  }

  declareCheck(playerId: string): CheckResult {
    const result = declareCheck(this.current, playerId);
    if (result.ok) this.current = result.table;
    return result;
  }

  /** A player leaves (AFK forfeit); updates the table and the teams. */
  removePlayer(playerId: string): void {
    const out = removePlayer(this.current, this.teams, playerId, this.rules);
    this.current = out.table;
    this.teams = out.groups;
  }
}
