import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { resolveMatchConfig } from '@/lib/games/shared/game-configs';
import socketEventbus from '@/lib/socket/eventbus';
import type { HostedRebalancePayload } from '@/lib/socket/eventbus';
import type { GameType, MatchGroup } from '@/lib/gaas/types';

/**
 * Tenant-triggered on-demand rebalance of a game's HOSTED matchmaking
 * pool — same REST → live-socket-process bridge pattern as
 * /sessions/[id]/start (socketEventbus.dispatch, a game's own
 * socket-handlers.ts subscribes and does the real work), same auth
 * shape too. Not session-scoped like that one, though — rebalancing
 * operates on the whole staged hosted pool for a game (however many
 * submitGroup calls a tenant made), not one specific session, so this
 * lives at the matchmaking level, not under /sessions.
 *
 * This needs the result back — the rebalanced teams. Eventbus.dispatch()
 * is fully synchronous (see Eventbus.ts), so a subscriber calling the
 * payload's callback synchronously resolves the wrapping Promise on the
 * very next microtask. A bounded timeout guards the one real failure mode:
 * if nobody's subscribed for the requested game at all (game not running,
 * or doesn't support hosted rebalancing), dispatch() silently no-ops
 * and the callback would never fire — without the timeout, this route
 * would hang forever instead of returning a clean error.
 */
export async function POST(req: NextRequest) {
  const game = req.nextUrl.searchParams.get('game') as GameType | null;
  if (!game) return NextResponse.json({ error: 'Missing game query param' }, { status: 400 });

  return withApiKey(req, async (req, ctx) => {
    console.log(`[matchmaking/rebalance] POST game=${game} tenant=${ctx.tenant.id}`);

    const body = await req.json().catch(() => ({}));
    let config;
    try {
      config = resolveMatchConfig(game, body?.matchConfig);
    } catch (err: any) {
      return NextResponse.json({ error: `Unknown game: ${game}` }, { status: 400 });
    }

    // Tenant-adjustable, but bounded — not trusted as-is. Real fixes
    // over the original version: `||` treats 0 as falsy, which would
    // silently ignore a tenant explicitly requesting an instant-fail
    // (0ms) timeout and fall back to the default instead; `??` only
    // falls back when the field is actually absent. Separately, an
    // UNBOUNDED tenant-supplied value (e.g. 999999999) would let a
    // request tie up a connection indefinitely — clamped to a sane
    // range instead, same discipline as resolveMatchConfig's own
    // clamping for matchConfig fields.
    const REBALANCE_TIMEOUT_MS = Math.min(10_000, Math.max(100, body?.rebalance_timeout ?? 3_000));

    const result = await new Promise<MatchGroup[] | null | 'timeout'>((resolve) => {
      const timer = setTimeout(() => resolve('timeout'), REBALANCE_TIMEOUT_MS);
      const payload: HostedRebalancePayload = {
        game,
        tenantId: ctx.tenant.id,
        config,
        callback: (r) => { clearTimeout(timer); resolve(r); },
      };
      socketEventbus.dispatch('hosted:rebalance_pool_request', payload);
    });

    if (result === 'timeout') {
      console.error(`[matchmaking/rebalance] no subscriber responded for game=${game} within ${REBALANCE_TIMEOUT_MS}ms`);
      return NextResponse.json({ error: 'Game server did not respond — is this game currently running?' }, { status: 503 });
    }
    if (result === null) {
      return NextResponse.json({ error: 'Not enough staged players to form a valid match' }, { status: 409 });
    }

    return NextResponse.json({ groups: result });
  });
}