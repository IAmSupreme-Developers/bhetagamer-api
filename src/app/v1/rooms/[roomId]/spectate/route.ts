import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { getSessionById, mintSpectatorToken, SESSION_TTL } from '@/lib/gaas/service';
import { gameStateManager } from '@/lib/game-engine-multi/GameStateManager';
import { SPECTATABLE_GAMES } from '@/lib/gaas/room-access';
import type { GameType } from '@/lib/gaas/types';

// POST /api/v1/rooms/:roomId/spectate
//
// Mints a token that lets a viewer WATCH this room over the game's socket
// (connect with it, then emit game:spectate) without being able to play. The
// tenant calls this from its own backend when a viewer opens a stream, so the
// API key never reaches the browser.
export async function POST(req: NextRequest, { params }: { params: Promise<{ roomId: string }> }) {
  const { roomId } = await params;

  return withApiKey(req, async (_, ctx) => {
    const room = gameStateManager.getRoom(roomId);
    const sessionId = room?.gameData?.sessionId as string | undefined;

    // 404 for every reason a room can't be watched — unknown id, already over, no session
    // (training/unhosted), or someone else's session — so this can't be used to probe
    // which room ids exist on other tenants.
    if (!room || !sessionId || (room.state !== 'playing' && room.state !== 'paused')) {
      return NextResponse.json({ error: 'Room not found' }, { status: 404 });
    }
    const session = await getSessionById(sessionId, room.gameType as GameType);
    if (!session || session.tenantId !== ctx.tenant.id) {
      return NextResponse.json({ error: 'Room not found' }, { status: 404 });
    }

    if (!SPECTATABLE_GAMES.has(room.gameType)) {
      return NextResponse.json({ error: `Spectating is not supported for ${room.gameType}` }, { status: 400 });
    }

    const spectatorToken = mintSpectatorToken({
      sessionId, tenantId: ctx.tenant.id, game: room.gameType as GameType,
      mode: session.mode, matchType: session.matchType,
    });

    return NextResponse.json({ roomId: room.id, game: room.gameType, spectatorToken, expiresIn: SESSION_TTL });
  });
}
