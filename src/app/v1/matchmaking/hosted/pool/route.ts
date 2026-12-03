import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { resolveMatchConfig } from '@/lib/games/shared/game-configs';
import socketEventbus from '@/lib/socket/eventbus';
import type { HostedGetPoolPayload } from '@/lib/socket/eventbus';
import type { GameType, MatchGroup } from '@/lib/gaas/types';

/**
 * 📄 FILE PURPOSE
 * ────────────────────────────────────────────────────────────────────
 * Read-only counterpart to submit-group/start-match/rebalance — lets a
 * tenant server (running its own timer/UI on top of hosted
 * matchmaking, deciding for itself when a "lobby" is ready) actually
 * check current pool state instead of guessing blind or hardcoding
 * timing. No mutation, no side effect on betagamer's side.
 */
export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const game = req.nextUrl.searchParams.get('game') as GameType | null;
  if (!game) return NextResponse.json({ error: 'Missing game query param' }, { status: 400 });

  return withApiKey(req, async (req, ctx) => {
    let config;
    try {
      config = resolveMatchConfig(game, undefined);
    } catch {
      return NextResponse.json({ error: `Unknown game: ${game}` }, { status: 400 });
    }

    const TIMEOUT_MS = 3_000;

    const result = await new Promise<MatchGroup[] | 'timeout'>((resolve) => {
      const timer = setTimeout(() => resolve('timeout'), TIMEOUT_MS);
      const payload: HostedGetPoolPayload = {
        game,
        tenantId: ctx.tenant.id,
        config,
        callback: (r) => { clearTimeout(timer); resolve(r); },
      };
      socketEventbus.dispatch('hosted:get_pool_request', payload);
    });

    if (result === 'timeout') {
      return NextResponse.json({ error: 'Game server did not respond — is this game currently running?' }, { status: 503 });
    }

    return NextResponse.json({ pool: result });
  });
}