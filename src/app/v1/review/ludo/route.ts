import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { runLudoReview } from '@/lib/gaas/review';

// POST /api/v1/review/ludo
// Body: { record } (the ludo match record from a `game.ended` webhook) | { setup: { players, colors?, rules? }, moves: [{ type: 'roll', playerId, dice } | { type: 'move', playerId, tokenId } | { type: 'remove', playerId }] }, optional { rollouts } (16 to 300).
// Returns the review: every real choice (two or more tokens that could move) played out and rated against the best token, each player's accuracy and grade,
// and match stats (rolls, sixes, captures, tokens home). The numbers are estimates from imaginary games. Forced moves are counted, not rated; dice luck is not rated yet.
// Nothing is stored. 503 when reviews are not enabled on this server, 429 when the service is busy.
export async function POST(req: NextRequest) {
  return withApiKey(req, async (req) => {
    const body = await req.json().catch(() => null);
    const out = await runLudoReview(body);
    return NextResponse.json(out.body, { status: out.status });
  });
}
