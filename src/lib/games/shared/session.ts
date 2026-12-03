import { gameStateManager } from '@/lib/game-engine-multi/GameStateManager';
import { endSession, getSessionById } from '../../gaas/service';
import { dispatchWebhook } from '../../gaas/events';
import { persistGameRecord } from '../../game-engine-multi/utils/persistGameRecord';
import type { GameType, BotGameType, GameResult, GameResultGroup } from '../../gaas/types';

export function markSessionEnded(
  roomId: string,
  game: string,
  winner: string | undefined,
  reason: string,
  extra?: Record<string, unknown>,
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

  const duration = room ? Math.floor((Date.now() - room.createdAt) / 1000) : 0;

  const groups: GameResultGroup[] = (room?.players ?? []).map(p => ({
    id: p.id,
    players: [{ id: p.id, displayName: p.username }],
    won: winner ? p.id === winner : false,
  }));

  const result: GameResult = {
    winnerGroupId: winner ?? undefined,
    reason: reason as GameResult['reason'],
    duration,
    groups,
    finalState: extra as Record<string, unknown> | undefined,
    winner: winner ?? null,
  };

  endSession(sessionId, game as GameType, result)
    .then(() => dispatchWebhook({ sessionId: sessionId!, game: game as GameType, event: 'game.ended', extra: { matchId: roomId, sessionIds, result } }))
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
