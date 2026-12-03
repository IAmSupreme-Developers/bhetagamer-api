import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { resolveMatchConfig } from '@/lib/games/shared/game-configs';
import socketEventbus from '@/lib/socket/eventbus';
import type { HostedPromoteTicketPayload } from '@/lib/socket/eventbus';
import type { GameType, MatchGroup } from '@/lib/gaas/types';

/**
 * 📄 FILE PURPOSE
 * ────────────────────────────────────────────────────────────────────
 * Explicitly promotes a forming ticket (created via POST .../ticket,
 * filled via POST .../players) to pooled — the tenant decides a team
 * is "done," not a size threshold, not a timer. There is no automatic
 * promotion path for hosted, ever. Once pooled, the ticket becomes
 * visible via GET .../pool and eligible for POST .../start-match.
 */
export const runtime = 'nodejs';

/**
 * 🎯 POST /api/v1/matchmaking/hosted/ticket/[id]/promote?game=X
 * 📥 Takes: `id` (the ticketId) from the URL path; query `game`;
 *   optional body.matchConfig.
 * 📤 Sends back:
 *   - 200 `{group}` — the promoted ticket, in the same MatchGroup shape
 *     submit-group/get-pool already use
 *   - 404 if the ticket doesn't exist or wasn't forming
 *   - 503 if nothing's listening for this game
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: ticketId } = await params;
  const game = req.nextUrl.searchParams.get('game') as GameType | null;
  if (!game) return NextResponse.json({ error: 'Missing game query param' }, { status: 400 });

  return withApiKey(req, async (req, ctx) => {
    const body = await req.json().catch(() => ({}));
    let config;
    try {
      config = resolveMatchConfig(game, body?.matchConfig);
    } catch {
      return NextResponse.json({ error: `Unknown game: ${game}` }, { status: 400 });
    }

    const TIMEOUT_MS = 3_000;
    const result = await new Promise<MatchGroup | null | 'timeout'>((resolve) => {
      const timer = setTimeout(() => resolve('timeout'), TIMEOUT_MS);
      const payload: HostedPromoteTicketPayload = {
        game, tenantId: ctx.tenant.id, config, ticketId,
        callback: (r) => { clearTimeout(timer); resolve(r); },
      };
      socketEventbus.dispatch('hosted:promote_ticket_request', payload);
    });

    if (result === 'timeout') {
      return NextResponse.json({ error: 'Game server did not respond — is this game currently running?' }, { status: 503 });
    }
    if (result === null) {
      return NextResponse.json({ error: 'Ticket not found, or no longer forming' }, { status: 404 });
    }
    return NextResponse.json({ group: result });
  });
}