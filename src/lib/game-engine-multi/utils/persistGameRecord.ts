/**
 * Called at game-end in each socket handler alongside markSessionEnded.
 * Saves the game record then asynchronously grades players.
 * Never throws — failures are logged only.
 */
import type { GameResult } from '../../gaas/types';
import type { BotGameType } from '../../gaas/types';

interface RecordInput {
  tenantId:  string;
  game:      BotGameType;
  sessionId: string;
  players:   Array<{ id: string; displayName: string }>;
  moves:     unknown[];
  result:    GameResult;
}

export function persistGameRecord(input: RecordInput): void {
  Promise.resolve().then(async () => {
    const [{ saveGameRecord, savePlayerGrades }, { gradeGameRecord }] = await Promise.all([
      import('../../gaas/bot-service'),
      import('./PlayerGrader'),
    ]);

    const record = await saveGameRecord(input.tenantId, input.game, {
      sessionId: input.sessionId,
      players:   input.players,
      moves:     input.moves,
      result:    input.result,
    });

    const grades = gradeGameRecord(record);
    await savePlayerGrades(record.id, grades);

    // Trigger auto-retrain check for learned bots of this tenant+game
    const { checkAutoRetrain } = await import('../BotTrainer');
    checkAutoRetrain(input.tenantId, input.game).catch(() => {});

    // Game review (chess): asked of the bots service and stored on the record when it answers. Never blocks or fails the save above.
    const { reviewSavedRecord, requestChessReview } = await import('../../gaas/review');
    const { saveGameAnalysis } = await import('../../gaas/bot-service');
    reviewSavedRecord(record, { request: (moves) => requestChessReview(moves), save: saveGameAnalysis }).catch(() => {});
  }).catch((err) => {
    console.error('[persistGameRecord] failed:', err);
  });
}
