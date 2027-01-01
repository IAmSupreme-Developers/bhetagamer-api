import { gameStateManager } from '@/lib/game-engine-multi/GameStateManager';
import type { ChessGameData } from './types';
import type { GameResult, GameResultGroup } from '../../gaas/types';
import { matchRecordOf } from './record';
import { resultGroups } from '../shared/result-groups';

export function markSessionEnded(
  roomId: string,
  winner: string | undefined,
  reason: string,
  pgn?: string,
  fen?: string,
  /** Free-form facts about the ending, kept on the result as `finalState` (a tenant stop: { abortReason, abortedBy }). */
  extra?: Record<string, unknown>,
): void {
  const room = gameStateManager.getRoom(roomId);
  const gameData = room?.gameData as ChessGameData | undefined;
  const sessionId = gameData?.sessionId;
  if (!sessionId) return;

  // Every participant's session, not just the one picked for gameData.
  // sessionId — needed for a hosted match, where each player mints their
  // OWN independent session (see match.started's own dispatch for the
  // full explanation). Falls back to just [sessionId] for older rooms
  // that started before playerSessionIds existed.
  const playerSessionIds = (gameData as any)?.playerSessionIds as Record<string, string> | undefined;
  const sessionIds = playerSessionIds ? Object.values(playerSessionIds) : [sessionId];

  const duration = room ? Math.floor((Date.now() - room.createdAt) / 1000) : 0;

  // The same builder every game uses (shared/result-groups.ts), so chess is read the way every other game is.
  const groups: GameResultGroup[] = resultGroups(room?.players ?? [], winner);

  // The match record the tenant keeps: every action, the setup, the whole game's PGN and the final position (see record.ts).
  let record: Record<string, unknown> | undefined;
  try { record = gameData ? matchRecordOf(gameData, { winner, reason }) : undefined; } catch (err) { console.error('[chess] building the webhook record failed:', err); }

  const result: GameResult = {
    winnerGroupId: groups.find((g) => g.won)?.id ?? winner ?? undefined,
    reason: reason as GameResult['reason'],
    duration,
    groups,
    pgn,
    fen: fen ?? gameData?.fen,
    ...(extra ? { finalState: extra } : {}),
    winner: winner ?? null,
  };

  import('../../gaas/service').then(({ endSession, getSessionById }) =>
    endSession(sessionId, 'chess', result)
      .then(() => import('../../gaas/events').then(({ dispatchWebhook }) =>
        dispatchWebhook({ sessionId: sessionId!, game: 'chess', event: 'game.ended', extra: { matchId: roomId, sessionIds, result, ...(record ?? {}) } })
      ))
      .then(() => getSessionById(sessionId, 'chess'))
      .then((session) => {
        if (!session || !room) return;
        import('../../game-engine-multi/utils/persistGameRecord').then(({ persistGameRecord }) =>
          persistGameRecord({
            tenantId: session.tenantId,
            game: 'chess',
            sessionId,
            players: room.players.map(p => ({ id: p.id, displayName: p.username })),
            moves: (pgn ?? '').split(/\s+/).filter(t => !/^\d+\./.test(t) && t),
            result,
          })
        );
      })
  ).catch((err) => console.error('[chess] markSessionEnded failed:', err));
}
