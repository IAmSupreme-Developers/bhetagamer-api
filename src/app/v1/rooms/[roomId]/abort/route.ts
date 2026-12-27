import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { gameStateManager } from '@/lib/game-engine-multi/GameStateManager';
import { tenantOfRoom } from '@/lib/gaas/room-access';
import { getAbortHook, MAX_ABORT_REASON } from '@/lib/games/shared/abort';

/**
 * POST /api/v1/rooms/:roomId/abort
 * Stops a match that is running (or paused for a dropped player) and ends it with no winner.
 *
 * 📥 Optional body: { reason?: string } — free text from the tenant (e.g. "unrecognized_start"), at most 200 characters.
 * 📤 What happens: the players are told over the socket (`game:over` with `reason: 'cancelled'` and `abortReason`), and the
 *   tenant gets the usual `game.ended` webhook with `result.reason: 'cancelled'` and `result.finalState` holding
 *   `{ abortReason, abortedBy: 'tenant' }`. The players are free to join other matches straight away.
 * 🔒 Only the tenant that owns the match can abort it. Anything else (unknown id, another tenant's room, a room with no
 *   session) answers 404, so ids of other tenants' rooms cannot be probed. Own room already over: 409.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ roomId: string }> }) {
  const { roomId } = await params;

  return withApiKey(req, async (req, ctx) => {
    const room = gameStateManager.getRoom(roomId);
    const owner = room ? await tenantOfRoom(room).catch(() => null) : null;
    if (!room || !owner || owner !== ctx.tenant.id) {
      return NextResponse.json({ error: 'Room not found' }, { status: 404 });
    }
    if (room.state !== 'playing' && room.state !== 'paused') {
      return NextResponse.json({ error: 'Match is not running', state: room.state }, { status: 409 });
    }

    const hook = getAbortHook(room.gameType);
    if (!hook) {
      return NextResponse.json({ error: `Aborting a match is not supported for ${room.gameType}` }, { status: 400 });
    }

    const body = await req.json().catch(() => ({}));
    const reason = typeof body?.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, MAX_ABORT_REASON) : 'unspecified';

    hook(room.id, { reason });
    return NextResponse.json({ status: 'aborted', roomId: room.id, game: room.gameType, reason });
  });
}
