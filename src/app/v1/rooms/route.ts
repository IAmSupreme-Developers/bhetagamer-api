import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { spectatableRoomsOf } from '@/lib/gaas/room-access';

// GET /api/v1/rooms?game=chess|checkers|connect4|tictactoe|chkobe|ludo|archery
//
// The live matches of the CALLING tenant that can be watched (see POST /v1/rooms/:roomId/spectate). It needs the tenant's API
// key, and it never lists another tenant's rooms — room ids and player names are private to the tenant that ran the match.
export async function GET(req: NextRequest) {
  return withApiKey(req, async (_, ctx) => {
    const rooms = (await spectatableRoomsOf(ctx.tenant.id, req.nextUrl.searchParams.get('game')))
      .map(r => ({
        roomId:  r.id,
        game:    r.gameType,
        players: r.players.map(p => ({ id: p.id, username: p.username })),
        moveCount: r.moveHistory.length,
      }));
    return NextResponse.json({ rooms });
  });
}
