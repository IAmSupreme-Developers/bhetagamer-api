import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { runChkobeReview } from '@/lib/gaas/review';

// POST /api/v1/review/chkobe
// Body: { record: { setup, moves }, reveal, playerId? } for ONE player's choices. `record` and `reveal` are what the match's `game.ended` webhook carried: the public record (no hands) and
// the secret cards (what each player was dealt and drew), which only the tenant is sent. The record's own `reveal` field is read when `reveal` is left out. `playerId` says whose choices
// to review (left out when the reveal holds only one player: send only the player's own cards and nobody else's are needed). Optional { rollouts } (16 to 300, default 60).
// The match is replayed and the cards are checked against it, so an invented hand is refused. Returns the review: each time the player had a real choice (a playable card, a jack for each
// suit it could ask for, or drawing), every option played out on the real rules with everyone else's cards dealt at random from what the player could not see, the choice rated against the
// best, and the player's accuracy, grade, forgotten Check! calls and first mistake. The numbers are estimates from imaginary games. Nothing is stored.
// 503 when reviews are not enabled on this server, 429 when the service is busy.
export async function POST(req: NextRequest) {
  return withApiKey(req, async (req) => {
    const body = await req.json().catch(() => null);
    const out = await runChkobeReview(body);
    return NextResponse.json(out.body, { status: out.status });
  });
}
