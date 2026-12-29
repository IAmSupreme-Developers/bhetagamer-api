import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { runArcheryReview } from '@/lib/gaas/review';

// POST /api/v1/review/archery
// Body: { record } (the archery match record from a `game.ended` webhook: only its setup and moves are read), or { setup: { players, seed, nowMs, config? }, moves: [...] }
// (every action in order; each shot carries the secret seed the server picked, which is public once the shot is taken).
// Returns the review: every arrow split into skill and luck. The arrow is replayed with the player's own aim and hand sway but without the secret error, and how far that is from
// the centre is the rating; the difference to where the arrow went is luck. Also the aim that would have centred it, whether a steadier bow or straighter arrow was lying on the range,
// each player's accuracy, grade, points and first mistake, and the result. Every number is exact (the flight is deterministic). Nothing is stored.
// 503 when reviews are not enabled on this server.
export async function POST(req: NextRequest) {
  return withApiKey(req, async (req) => {
    const body = await req.json().catch(() => null);
    const out = await runArcheryReview(body);
    return NextResponse.json(out.body, { status: out.status });
  });
}
