import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { runCheckersReview } from '@/lib/gaas/review';

// POST /api/v1/review/checkers
// Body: { moves: [...] } (the turns played, Red first, each as { from, path, captures } or the old { from, to, captures? }), or { record } (the checkers match
// record from a `game.ended` webhook). Optional { depth } (2 to 9 plies of look-ahead, default 7): deeper is slower.
// Returns the review: before every turn that had a choice, each legal move valued by a look-ahead search, the move rated against the best one found, each side's
// accuracy, grade and first mistake, and the result. It is an estimate of the position (`proven` marks where the search saw the game won or lost). Nothing is stored.
// 503 when reviews are not enabled on this server, 429 when the service is busy.
export async function POST(req: NextRequest) {
  return withApiKey(req, async (req) => {
    const body = await req.json().catch(() => null);
    const out = await runCheckersReview(body);
    return NextResponse.json(out.body, { status: out.status });
  });
}
