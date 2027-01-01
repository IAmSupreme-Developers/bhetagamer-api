import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { resolveMatchConfig, tableProblem } from '@/lib/games/shared/game-configs';
import socketEventbus from '@/lib/socket/eventbus';
import type { HostedStartMatchPayload } from '@/lib/socket/eventbus';
import type { GameType } from '@/lib/gaas/types';

/**
 * 📄 FILE PURPOSE
 * ────────────────────────────────────────────────────────────────────
 * 🏢 REST counterpart to hosted:start_match — fires a match right now
 * from specific groups already sitting in the hosted pool (populated
 * via POST .../hosted/submit-group). Same reasoning as that route's own
 * header: a tenant's own backend server never holds a socket
 * connection, so this had to exist as REST too, not just a socket event.
 *
 * 🚀 No wait, no starting countdown — the tenant already decided by
 * calling this; it just executes it. Same "hosted means full control"
 * principle as everywhere else in this codebase's hosted matchmaking.
 */
export const runtime = 'nodejs';

/**
 * 🎯 POST /api/v1/matchmaking/hosted/start-match?game=X
 *
 * 📥 TAKES:
 *   - query: `game` (required)
 *   - body.groupIds: string[] (required) — which groups from THIS
 *     tenant's own hosted pool to match together (tenant-scoped
 *     automatically via ctx.tenant.id — see GroupMatchmakerV2.ts's
 *     hostedKey partitioning)
 *   - body.matchConfig?: Partial<MatchConfig>
 *   - body.timeout_ms?: number — bounded 100ms–10s
 *
 * 📤 SENDS BACK:
 *   - 200 `{groupCount}` on success — the room is created directly via
 *     onMatchFound, same path an auto-queue match takes; each matched
 *     player's OWN client learns about it the normal way (their game's
 *     own "started" event, e.g. fight:started for fight-arena)
 *   - 409 if fewer than minGroups were found among the given groupIds
 *   - 422 if the game cannot seat that many groups (a 1v1 game given three) or cannot deal the table
 *   - 503 if no game server responded in time
 *   - 400 for a missing/unknown game or malformed body
 */
export async function POST(req: NextRequest) {
  const game = req.nextUrl.searchParams.get('game') as GameType | null;
  if (!game) return NextResponse.json({ error: 'Missing game query param' }, { status: 400 });

  return withApiKey(req, async (req, ctx) => {
    const body = await req.json().catch(() => ({}));
    const groupIds: string[] = Array.isArray(body?.groupIds) ? body.groupIds : [];
    if (groupIds.length === 0) {
      return NextResponse.json({ error: 'groupIds must be a non-empty array' }, { status: 400 });
    }

    let config;
    try {
      config = resolveMatchConfig(game, body?.matchConfig);
    } catch {
      return NextResponse.json({ error: `Unknown game: ${game}` }, { status: 400 });
    }

    // A game that cannot seat this many sides is told so here, before anything starts (what each game seats is GAME_TABLES in game-configs.ts).
    // Only "too many" is refused here: "not enough groups" has always been answered below, with a 409, and stays that way. The matchmaker's own
    // gate, when the match is handed to the game, checks the whole table again.
    const tooBig = tableProblem(game, { groups: groupIds.length }, 'too-big');
    if (tooBig) return NextResponse.json({ error: tooBig, code: 'table_not_supported' }, { status: 422 });

    const TIMEOUT_MS = Math.min(10_000, Math.max(100, body?.timeout_ms ?? 3_000));

    const result = await new Promise<{ groupCount: number } | { error: string; message: string } | null | 'timeout'>((resolve) => {
      const timer = setTimeout(() => resolve('timeout'), TIMEOUT_MS);
      const payload: HostedStartMatchPayload = {
        game,
        tenantId: ctx.tenant.id,
        config,
        groupIds,
        callback: (r) => { clearTimeout(timer); resolve(r); },
      };
      socketEventbus.dispatch('hosted:start_match_request', payload);
    });

    if (result === 'timeout') {
      return NextResponse.json({ error: 'Game server did not respond — is this game currently running?' }, { status: 503 });
    }
    if (result === null) {
      return NextResponse.json({ error: 'Not enough valid groups among the given groupIds' }, { status: 409 });
    }

    if ('error' in result) {
      return NextResponse.json({ error: result.message, code: result.error }, { status: 422 });
    }

    return NextResponse.json(result);
  });
}