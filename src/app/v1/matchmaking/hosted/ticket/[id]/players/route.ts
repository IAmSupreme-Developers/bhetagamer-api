import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { resolveMatchConfig } from '@/lib/games/shared/game-configs';
import socketEventbus from '@/lib/socket/eventbus';
import type { HostedAddPlayerPayload } from '@/lib/socket/eventbus';
import type { GameType } from '@/lib/gaas/types';

/**
 * 📄 FILE PURPOSE
 * ────────────────────────────────────────────────────────────────────
 * Adds one specific, already-connected player to one specific forming
 * ticket (created via POST .../ticket), by id — the tenant chooses
 * exactly which ticket a player joins, unlike the auto-queue's
 * automatic matching. playerId is resolved server-side against
 * GroupMatchmaker's connectedPlayers registry, same as every other
 * hosted route — a REST-only tenant server never needs to supply a
 * socketId it couldn't know.
 */
export const runtime = 'nodejs';

/**
 * 🎯 POST /api/v1/matchmaking/hosted/ticket/[id]/players?game=X
 * 📥 Takes: `id` (the ticketId) from the URL path; query `game`;
 *   body.playerId (required); optional body.matchConfig.
 * 📤 Sends back:
 *   - 200 `{result: 'ok'}` on success
 *   - 404 if the ticket doesn't exist or isn't forming anymore
 *   - 409 if the player isn't currently connected, or the ticket's full
 *   - 503 if nothing's listening for this game
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: ticketId } = await params;
  const game = req.nextUrl.searchParams.get('game') as GameType | null;
  if (!game) return NextResponse.json({ error: 'Missing game query param' }, { status: 400 });

  return withApiKey(req, async (req, ctx) => {
    const body = await req.json().catch(() => ({}));
    const playerId: string | undefined = body?.playerId;
    if (!playerId) return NextResponse.json({ error: 'playerId is required' }, { status: 400 });

    let config;
    try {
      config = resolveMatchConfig(game, body?.matchConfig);
    } catch {
      return NextResponse.json({ error: `Unknown game: ${game}` }, { status: 400 });
    }

    const TIMEOUT_MS = 3_000;
    const result = await new Promise<'ok' | 'ticket_not_found' | 'not_connected' | 'busy' | 'full' | 'timeout'>((resolve) => {
      const timer = setTimeout(() => resolve('timeout'), TIMEOUT_MS);
      const payload: HostedAddPlayerPayload = {
        game, tenantId: ctx.tenant.id, config, ticketId, playerId,
        callback: (r) => { clearTimeout(timer); resolve(r); },
      };
      socketEventbus.dispatch('hosted:add_player_request', payload);
    });

    if (result === 'timeout') {
      return NextResponse.json({ error: 'Game server did not respond — is this game currently running?' }, { status: 503 });
    }
    if (result === 'ticket_not_found') {
      return NextResponse.json({ error: 'Ticket not found, or no longer forming' }, { status: 404 });
    }
    if (result === 'not_connected' || result === 'busy' || result === 'full') {
      const error = result === 'not_connected' ? 'Player is not currently connected'
        : result === 'busy' ? 'Player is already in a match, the queue or another group'
        : 'Ticket is already full';
      return NextResponse.json({ error }, { status: 409 });
    }
    return NextResponse.json({ result });
  });
}