import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { getSessionById, mintSessionToken, SESSION_TTL } from '@/lib/gaas/service';
import { gameStateManager } from '@/lib/game-engine-multi/GameStateManager';
import { GAME_TABLE } from '@/lib/gaas/types';
import type { GameType } from '@/lib/gaas/types';

// POST /api/v1/sessions/:id/token?game=chess
// Body: { playerId }
//
// A fresh token for a player who is ALREADY in this session. A player's token lives only a few minutes and is checked when the
// socket connects, so a player who drops mid-match and comes back later is turned away at the door. The tenant's own backend
// (which has already authenticated that player) asks for a new one here; it never reaches the browser with the API key.
//
// It only ever re-issues what the session already granted: same session, same player, same game. It does not add anyone to a
// session, and it refuses a session that has ended or a player whose match is already over.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const game = req.nextUrl.searchParams.get('game') as GameType | null;
  if (!game || !Object.prototype.hasOwnProperty.call(GAME_TABLE, game)) return NextResponse.json({ error: 'Missing or unknown game query param' }, { status: 400 });

  return withApiKey(req, async (_, ctx) => {
    const body = await req.json().catch(() => null) as { playerId?: unknown } | null;
    const playerId = typeof body?.playerId === 'string' || typeof body?.playerId === 'number' ? String(body.playerId) : '';
    if (!playerId) return NextResponse.json({ error: 'playerId is required' }, { status: 400 });

    const session = await getSessionById(id, game);

    // 404 for every reason the caller cannot have a token for this: no such session, someone else's session, or a player who is
    // not part of it — so this cannot be used to find out which sessions or players exist on other tenants.
    if (!session || session.tenantId !== ctx.tenant.id || !session.players.some(p => String(p.id) === playerId)) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 });
    }

    if (session.status === 'ended') {
      return NextResponse.json({ error: 'Session already ended' }, { status: 409 });
    }

    // The match this player was in is already over (for instance their reconnect window ran out): a fresh token would only
    // let them connect to nothing.
    const room = gameStateManager.getRoomByPlayerId(playerId);
    if (room && room.state === 'finished') {
      return NextResponse.json({ error: 'Match already ended' }, { status: 409 });
    }

    const sessionToken = mintSessionToken({
      sessionId: session.id, tenantId: ctx.tenant.id, game: session.game,
      mode: session.mode, matchType: session.matchType, roomCode: session.roomCode,
      roster: session.players, playerId,
    });

    return NextResponse.json({ sessionToken, expiresIn: SESSION_TTL });
  });
}
