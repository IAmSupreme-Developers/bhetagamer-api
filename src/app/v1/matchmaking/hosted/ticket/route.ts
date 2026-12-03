import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { resolveMatchConfig } from '@/lib/games/shared/game-configs';
import socketEventbus from '@/lib/socket/eventbus';
import type { HostedCreateTicketPayload } from '@/lib/socket/eventbus';
import type { GameType } from '@/lib/gaas/types';

/**
 * 📄 FILE PURPOSE
 * ────────────────────────────────────────────────────────────────────
 * The actual "setting teams" endpoint — creates an EMPTY, forming
 * hosted ticket a tenant can add players to over several separate
 * calls (POST .../players below), unlike submit-group's one-shot
 * "hand me everyone at once" shape. Same REST → live-process bridge
 * pattern as every other hosted route.
 */
export const runtime = 'nodejs';

/**
 * 🎯 POST /api/v1/matchmaking/hosted/ticket?game=X
 * 📥 Takes: query `game`; optional body.matchConfig override.
 * 📤 Sends back: `{ticketId}` on success; 503 if nothing's listening
 *   for this game, 400 for a missing/unknown game.
 */
export async function POST(req: NextRequest) {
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
    const result = await new Promise<{ ticketId: string } | null | 'timeout'>((resolve) => {
      const timer = setTimeout(() => resolve('timeout'), TIMEOUT_MS);
      const payload: HostedCreateTicketPayload = {
        game, tenantId: ctx.tenant.id, config,
        callback: (r) => { clearTimeout(timer); resolve(r); },
      };
      socketEventbus.dispatch('hosted:create_ticket_request', payload);
    });

    if (result === 'timeout') {
      return NextResponse.json({ error: 'Game server did not respond — is this game currently running?' }, { status: 503 });
    }
    return NextResponse.json(result);
  });
}