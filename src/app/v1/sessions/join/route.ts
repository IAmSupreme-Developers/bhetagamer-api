import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { getPrivateSessionByRoomCode, getTenantById, mintSessionToken } from '@/lib/gaas/service';
import { supabase } from '@/lib/gaas/db';
import { GAME_TABLE } from '@/lib/gaas/types';
import { dispatchWebhook } from '@/lib/gaas/events';
import type { GameType, SessionPlayer } from '@/lib/gaas/types';

// POST /api/v1/sessions/join
// Body: { roomCode, game, player: { id, displayName } }
export async function POST(req: NextRequest) {
  return withApiKey(req, async (req, ctx) => {
    const body = await req.json().catch(() => null);

    if (!body?.roomCode || !body?.game || !body?.player?.id) {
      return NextResponse.json({ error: 'roomCode, game, and player.id are required' }, { status: 400 });
    }

    const session = await getPrivateSessionByRoomCode(body.roomCode, body.game as GameType, ctx.tenant.id);
    if (!session) {
      return NextResponse.json({ error: 'Room not found or already started' }, { status: 404 });
    }

    // Add joiner to players list
    const joiner: SessionPlayer = {
      id:          String(body.player.id),
      displayName: String(body.player.displayName || body.player.id),
    };

    const updatedPlayers = [...session.players, joiner];

    if (session.mode === 'test') {
      // Test session — update in memory only
      session.players = updatedPlayers;
    } else {
      await supabase.from(GAME_TABLE[session.game]).update({ players: updatedPlayers }).eq('id', session.id);
    }

    dispatchWebhook({
      sessionId: session.id,
      game: session.game,
      event: 'player.joined',
      extra: { player: joiner, players: updatedPlayers },
    });

    // Scoped to the joiner ONLY. The host already has their own token from
    // session creation (which only ever named the host); this must not be
    // a token that also lets its holder claim the host's playerId.
    const token = mintSessionToken({
      sessionId: session.id, tenantId: ctx.tenant.id, game: session.game,
      mode: session.mode, matchType: session.matchType, roomCode: session.roomCode,
      roster: updatedPlayers, playerId: joiner.id,
    });

    return NextResponse.json({
      sessionId:    session.id,
      sessionToken: token,
      expiresIn:    300,
      game:         session.game,
      mode:         session.mode,
      matchType:    session.matchType,
      players:      updatedPlayers,
      theme:        ctx.tenant.theme,
    });
  });
}
