import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { getSessionById, endSession } from '@/lib/gaas/service';
import { dispatchWebhook } from '@/lib/gaas/events';
import type { GameType } from '@/lib/gaas/types';

/**
 * POST /api/v1/sessions/:id/cancel?game=<game>
 * Cancels a pending session — e.g. a hosted pool never filled (incomplete
 * players), or a tenant simply gave up waiting. Only allowed on pending
 * sessions — active games must end via game logic (see markSessionEnded).
 *
 * 📥 Optional body: { reason?: string } — free-form, tenant-supplied (e.g.
 *   "incomplete_players", "pool_timeout"). Stored on the session's own
 *   result AND on the match.cancelled webhook, so a tenant doing real-
 *   money staking can tell "this pool never filled" apart from any other
 *   reason without guessing — previously this silently stored
 *   reason:'disconnect' regardless of why, and never fired a webhook at
 *   all, so a cancelled-before-start session was invisible to a tenant's
 *   own webhook-driven refund logic.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const game = req.nextUrl.searchParams.get('game') as GameType | null;
  if (!game) return NextResponse.json({ error: 'Missing game query param' }, { status: 400 });

  return withApiKey(req, async (req, ctx) => {
    const session = await getSessionById(id, game);

    if (!session || session.tenantId !== ctx.tenant.id) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 });
    }
    if (session.status !== 'pending') {
      return NextResponse.json({ error: 'Only pending sessions can be cancelled' }, { status: 409 });
    }

    const body = await req.json().catch(() => ({}));
    const reason: string = typeof body?.reason === 'string' && body.reason ? body.reason : 'unspecified';

    await endSession(id, game, {
      reason: 'cancelled',
      duration: 0,
      groups: [],
    });

    const cancelledAt = new Date().toISOString();
    await dispatchWebhook({ sessionId: id, game, event: 'match.cancelled', extra: { reason, cancelledAt } });

    return NextResponse.json({ status: 'cancelled', sessionId: id, reason });
  });
}
