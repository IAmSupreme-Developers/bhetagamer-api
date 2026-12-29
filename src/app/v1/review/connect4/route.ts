import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { runConnect4Review } from '@/lib/gaas/review';

// POST /api/v1/review/connect4
// Body: { moves: [3, 3, 2, ...] } (the columns dropped into, Red first) with an optional { config: { rows, cols, winLength } }, or { record } (the connect-four match
// record from a `game.ended` webhook). Optional { nodeBudget } (20 000 to 5 000 000): more makes more of the early moves exact, and is slower.
// Returns the review: before every move that had a choice, each column valued (win / draw / loss with best play, exact when the position could be solved),
// the move rated against the best column, each colour's accuracy, grade and first mistake, and the result. Nothing is stored.
// 503 when reviews are not enabled on this server, 429 when the service is busy.
export async function POST(req: NextRequest) {
  return withApiKey(req, async (req) => {
    const body = await req.json().catch(() => null);
    const out = await runConnect4Review(body);
    return NextResponse.json(out.body, { status: out.status });
  });
}
