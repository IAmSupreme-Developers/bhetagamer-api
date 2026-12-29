import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { getSessionById } from '@/lib/gaas/service';
import { getGameRecordBySession } from '@/lib/gaas/bot-service';
import { reviewServiceUrl, reviewStatusOf, REVIEWED_GAMES } from '@/lib/gaas/review';
import type { BotGameType, GameType } from '@/lib/gaas/types';

// GET /api/v1/sessions/:id/review?game=chess
// The game review of a finished session: per-move ratings, each player's accuracy, grade and performance rating, and the match details.
//   { status: 'ready', review }  | { status: 'pending' } (the match just ended, the review is still being made) | { status: 'unavailable', reason }
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const game = (req.nextUrl.searchParams.get('game') ?? 'chess') as GameType;
  if (!REVIEWED_GAMES.includes(game)) return NextResponse.json({ status: 'unavailable', reason: 'game_not_supported' });

  return withApiKey(req, async (_, ctx) => {
    const session = await getSessionById(id, game);
    if (!session || session.tenantId !== ctx.tenant.id) return NextResponse.json({ error: 'Session not found' }, { status: 404 });

    const record = await getGameRecordBySession(ctx.tenant.id, game as BotGameType, id);
    if (!record) return NextResponse.json({ status: 'pending' });
    return NextResponse.json(reviewStatusOf(record, reviewServiceUrl() !== null));
  });
}
