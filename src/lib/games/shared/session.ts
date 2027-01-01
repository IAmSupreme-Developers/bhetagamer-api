import { gameStateManager } from '@/lib/game-engine-multi/GameStateManager';
import { endSession, getSessionById } from '../../gaas/service';
import { dispatchWebhook } from '../../gaas/events';
import { persistGameRecord } from '../../game-engine-multi/utils/persistGameRecord';
import type { GameType, BotGameType, GameResult, GameResultGroup } from '../../gaas/types';

/** The parts of a room a game's webhook record is built from. */
export interface RecordRoom {
  moveHistory: unknown[];
  gameData: Record<string, unknown>;
}

/**
 * What a game adds to its `game.ended` webhook so the tenant can keep the match (the server keeps nothing): the moves,
 * the final state, anything the game decides. This file does not know what a record looks like. Each game defines its
 * own (tictactoe: TttMatchRecord in its package) and registers a builder for it from its own socket handler; the
 * builder's result is spread into the webhook as it is. A game that registers nothing adds nothing.
 */
export type WebhookRecordBuilder = (room: RecordRoom) => Record<string, unknown>;
const recordBuilders = new Map<string, WebhookRecordBuilder>();

export function registerWebhookRecord(game: string, build: WebhookRecordBuilder): void {
  recordBuilders.set(game, build);
}

/** The fields to add to a game's `game.ended` webhook, or undefined when it adds none (or the builder failed). */
export function recordForWebhook(game: string, room: RecordRoom | undefined): Record<string, unknown> | undefined {
  const build = recordBuilders.get(game);
  if (!build || !room) return undefined;
  try {
    return build(room);
  } catch (err) {
    // A broken record must never stop the match from being reported to the tenant.
    console.error(`[${game}] building the webhook record failed:`, err);
    return undefined;
  }
}

// The one reading of a finished table: every game's end report is built by resultGroups. It lives in its own file so a game that reports
// itself (chess) can use it without pulling in the session service.
import { resultGroups } from './result-groups';
export { resultGroups };

export function markSessionEnded(
  roomId: string,
  game: string,
  winner: string | undefined,
  reason: string,
  extra?: Record<string, unknown>,
  places?: ReadonlyArray<string>,
): void {
  const room = gameStateManager.getRoom(roomId);
  const sessionId = room?.gameData?.sessionId;
  if (!sessionId) return;

  // Every participant's session, not just the one picked for gameData.
  // sessionId — needed for a hosted match, where each player mints their
  // OWN independent session (see room-factory.ts's match.started dispatch
  // for the full explanation). Falls back to just [sessionId] for older
  // rooms that started before playerSessionIds existed.
  const playerSessionIds = room?.gameData?.playerSessionIds as Record<string, string> | undefined;
  const sessionIds = playerSessionIds ? Object.values(playerSessionIds) : [sessionId];

  const record = recordForWebhook(game, room);

  const duration = room ? Math.floor((Date.now() - room.createdAt) / 1000) : 0;

  const groups = resultGroups(room?.players ?? [], winner, places);

  const result: GameResult = {
    winnerGroupId: groups.find((g) => g.won)?.id ?? winner ?? undefined,
    reason: reason as GameResult['reason'],
    duration,
    groups,
    finalState: extra as Record<string, unknown> | undefined,
    winner: winner ?? null,
  };

  endSession(sessionId, game as GameType, result)
    .then(() => dispatchWebhook({ sessionId: sessionId!, game: game as GameType, event: 'game.ended', extra: { matchId: roomId, sessionIds, result, ...(record ?? {}) } }))
    .then(() => getSessionById(sessionId, game as GameType))
    .then((session) => {
      if (!session || !room) return;
      persistGameRecord({
        tenantId: session.tenantId,
        game: game as BotGameType,
        sessionId,
        players: room.players.map(p => ({ id: p.id, displayName: p.username })),
        moves: room.moveHistory ?? [],
        result,
      });
    })
    .catch((err) => console.error(`[${game}] markSessionEnded failed:`, err));
}
