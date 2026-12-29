import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { runTictactoeReview } from '@/lib/gaas/review';

// POST /api/v1/review/tictactoe
// Body: { moves: [4, 0, 8, ...] } (the cells marked, 0 to 8, X first), or { record } (the tic-tac-toe match record from a `game.ended` webhook).
// Returns the review: before every move that had a choice, each free cell valued exactly (win / draw / loss with best play from both sides), the move rated
// against the best cell, each mark's accuracy, grade and first mistake, and the result. Every rating is exact, not an estimate. Nothing is stored.
// 503 when reviews are not enabled on this server.
export async function POST(req: NextRequest) {
  return withApiKey(req, async (req) => {
    const body = await req.json().catch(() => null);
    const out = await runTictactoeReview(body);
    return NextResponse.json(out.body, { status: out.status });
  });
}
