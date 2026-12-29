import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { runReview } from '@/lib/gaas/review';

// POST /api/v1/review/chess
// Body: { record } (the chess match record from a `game.ended` webhook) | { moves: ["e4", "e5", ...] } | { pgn: "1. e4 e5 ..." }, optional { depth } (6 to 18).
// Returns the game review: every move rated (best ... blunder), each player's accuracy, grade 1-5 and performance rating, and the match details.
// Nothing is stored. Old matches can be reviewed by sending them again. 503 when reviews are not enabled on this server, 429 when the engine is busy.
export async function POST(req: NextRequest) {
  return withApiKey(req, async (req) => {
    const body = await req.json().catch(() => null);
    const out = await runReview(body);
    return NextResponse.json(out.body, { status: out.status });
  });
}
