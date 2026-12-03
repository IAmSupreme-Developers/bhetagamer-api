import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { getMatchmakingConfig, upsertMatchmakingConfig } from '@/lib/gaas/bot-service';
import { ALL_BOT_GAMES } from '@/lib/gaas/types';
import type { BotGameType } from '@/lib/gaas/types';

const VALID_GAMES: readonly BotGameType[] = ALL_BOT_GAMES;

// GET /api/v1/bots/matchmaking-config?game=chess
export async function GET(req: NextRequest) {
  return withApiKey(req, async (req, ctx) => {
    const game = req.nextUrl.searchParams.get('game') as BotGameType | null;
    if (!game || !VALID_GAMES.includes(game)) {
      return NextResponse.json({ error: 'Valid game query param required' }, { status: 400 });
    }
    const config = await getMatchmakingConfig(ctx.tenant.id, game);
    return NextResponse.json({ config });
  });
}

// PATCH /api/v1/bots/matchmaking-config
// Body: { game, fallbackDelaySec?, enabled? }
export async function PATCH(req: NextRequest) {
  return withApiKey(req, async (req, ctx) => {
    const body = await req.json().catch(() => null);
    if (!body?.game || !VALID_GAMES.includes(body.game)) {
      return NextResponse.json({ error: 'Valid game required' }, { status: 400 });
    }
    await upsertMatchmakingConfig(ctx.tenant.id, body.game, {
      fallbackDelaySec: body.fallbackDelaySec,
      enabled:          body.enabled,
    });
    return NextResponse.json({ ok: true });
  });
}
