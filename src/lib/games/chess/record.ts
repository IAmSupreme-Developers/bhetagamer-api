import { RULES_VERSION, buildMatchRecord, colorOf } from '@beta-gamer/chess';
import type { ChessAction, ChessConfig } from '@beta-gamer/chess';
import { Chess } from 'chess.js';
import type { ChessGameData } from './types';

/** Add one thing that happened to the room's action log. Set it on the game data BEFORE saving: updateGameState copies what it is given. */
export function logAction(gd: Pick<ChessGameData, 'actions'>, action: ChessAction): void {
  (gd.actions ??= []).push(action);
}

/** How the match ended, as the server knows it when it reports it: the winner (undefined for a draw) and the reason it uses. */
export interface EndInfo { winner?: string; reason: string }

/**
 * What the tenant is sent when a match ends: every action in order (`moves`), how the match started (`setup`), the final position with
 * the whole game's PGN, the clocks and the result (`snapshot`) and the rules version, built by @beta-gamer/chess by replaying the actions
 * with chess.js so the two always agree.
 *
 * Some endings are not an action the handlers log (a disconnect forfeit is reported by GameStateManager, an AFK forfeit and a timeout by the
 * timers just before they report): when the log has not ended the game but the server says it ended, the matching action is added here.
 * If the room has no log or the log is not a legal game, falls back to what the room holds.
 */
export function matchRecordOf(gd: Partial<ChessGameData>, end?: EndInfo): Record<string, unknown> {
  const players = gd.setup?.players;
  if (gd.setup && gd.actions) {
    const actions: ChessAction[] = [...gd.actions];
    let built = buildMatchRecord({ config: gd.setup.config }, actions);
    if (built.ok && !built.record.snapshot.result && end?.winner && players) {
      const loser = players.find((p) => p !== end.winner);
      const loserColor = loser === players[0] ? 'white' : 'black';
      const extra: ChessAction | null = end.reason === 'disconnect' ? { type: 'leave', color: loserColor }
        : end.reason === 'resignation' ? { type: 'resign', color: loserColor }
        : end.reason === 'afk_timeout' ? { type: 'afk' }
        : end.reason === 'timeout' ? { type: 'timeout' }
        : null;
      if (extra) built = buildMatchRecord({ config: gd.setup.config }, [...actions, extra]);
    } else if (built.ok && !built.record.snapshot.result && !end?.winner && end?.reason === 'draw by agreement') {
      built = buildMatchRecord({ config: gd.setup.config }, [...actions, { type: 'draw' }]);
    }
    if (built.ok) return { moves: built.record.moves, setup: { players: gd.setup.players, ...built.record.setup }, snapshot: built.record.snapshot, rulesVersion: built.record.rulesVersion };
    console.error(`[chess] the stored actions are not a legal game (${built.reason} at action ${built.at}); sending the room's own state`);
  }
  let turn: 'white' | 'black' | undefined;
  try { turn = gd.fen ? colorOf(new Chess(gd.fen).turn()) : undefined; } catch { turn = undefined; }
  return {
    moves: gd.actions ?? [],
    ...(gd.setup ? { setup: gd.setup } : {}),
    snapshot: { fen: gd.fen, pgn: gd.pgn, moves: [], clocks: undefined, result: null, turn },
    rulesVersion: RULES_VERSION,
  };
}

export type { ChessConfig };
