import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { runPoolReview } from '@/lib/gaas/review';

// POST /api/v1/review/pool
// Body: { moves: [{ type: 'shot', player, power, rotation, cue? }, ...] } with an optional { config } (the tenant's gameRules), or { record } (the pool match record from a
// `game.ended` webhook). Optional { randomShots } (0 to 600, default 80): more makes the search better and the review slower.
// Returns the review: every shot replayed with the package's physics and rated against the best shot the search could find (aimed at every ball and pocket, random and polished),
// each player's accuracy, grade, pots, fouls and first mistake, and the result. The best shot found is a lower bound, not a proof, and each one reported replays exactly
// with the package (its power, rotation and cue spot). Shots the server played for an AFK player are counted but not rated. Nothing is stored.
// 503 when reviews are not enabled on this server, 429 when the service is busy.
export async function POST(req: NextRequest) {
  return withApiKey(req, async (req) => {
    const body = await req.json().catch(() => null);
    const out = await runPoolReview(body);
    return NextResponse.json(out.body, { status: out.status });
  });
}
