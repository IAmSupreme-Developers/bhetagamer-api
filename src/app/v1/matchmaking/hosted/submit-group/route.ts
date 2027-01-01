import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { resolveMatchConfig, tableProblem } from '@/lib/games/shared/game-configs';
import socketEventbus from '@/lib/socket/eventbus';
import type { HostedSubmitGroupPayload } from '@/lib/socket/eventbus';
import type { GameType } from '@/lib/gaas/types';

/**
 * 📄 FILE PURPOSE
 * ────────────────────────────────────────────────────────────────────
 * 🏢 Lets a tenant's own backend server submit a pre-formed hosted-
 * matchmaking group WITHOUT ever opening a socket connection — this is
 * the whole reason this route exists: confirmed directly against a real
 * tenant integration (beta-gamer.js) that a tenant's server is 100%
 * REST, zero sockets, always. Before this route, hosted:submit_group
 * was ONLY reachable via a live socket event — meaning a real,
 * REST-only tenant server genuinely could not use hosted matchmaking at
 * all, no matter how the socket-side resolution logic was fixed.
 *
 * 🔌 Same REST → live-socket-process bridge as /api/v1/matchmaking/
 * rebalance (socketEventbus.dispatch, a game's own socket-handlers.ts
 * subscribes and does the real work) — same pattern, not reinvented.
 *
 * ⚠️ playerIds must belong to players who are CURRENTLY connected via
 * their OWN client (browser/app, using the SDK with their own session
 * token) — this route resolves them server-side against
 * GroupMatchmaker's connectedPlayers registry, populated the instant
 * each player's own socket authenticates. A playerId with no live
 * connection is silently dropped from the group, same as the socket-
 * event version's own behavior.
 */
export const runtime = 'nodejs';

/**
 * 🎯 POST /api/v1/matchmaking/hosted/submit-group?game=X
 *
 * 📥 TAKES:
 *   - query: `game` (required) — which game's hosted pool to submit into
 *   - body.playerIds: string[] (required) — ids of currently-connected
 *     players to group together
 *   - body.matchConfig?: Partial<MatchConfig> — same tenant-override
 *     shape POST /api/v1/sessions accepts, resolved/clamped via
 *     resolveMatchConfig before use
 *   - body.timeout_ms?: number — bounded 100ms–10s, same discipline as
 *     the rebalance route's own timeout handling
 *
 * 📤 SENDS BACK:
 *   - 200 `{groupId, playerCount}` on success
 *   - 422 if the game cannot seat a group of that size (a team in a game of single players)
 *   - 409 if fewer than groupMinSize playerIds resolved to a live
 *     connection
 *   - 503 if no game server responded in time (game not running)
 *   - 400 for a missing/unknown game or malformed body
 */
export async function POST(req: NextRequest) {
  const game = req.nextUrl.searchParams.get('game') as GameType | null;
  if (!game) return NextResponse.json({ error: 'Missing game query param' }, { status: 400 });

  return withApiKey(req, async (req, ctx) => {
    const body = await req.json().catch(() => ({}));
    const playerIds: string[] = Array.isArray(body?.playerIds) ? body.playerIds : [];
    if (playerIds.length === 0) {
      return NextResponse.json({ error: 'playerIds must be a non-empty array' }, { status: 400 });
    }

    let config;
    try {
      config = resolveMatchConfig(game, body?.matchConfig);
    } catch {
      return NextResponse.json({ error: `Unknown game: ${game}` }, { status: 400 });
    }

    // A game of single players is not given a team (what each game seats is GAME_TABLES in game-configs.ts). Only "too many" is refused here.
    const tooBig = tableProblem(game, { groupSizes: [playerIds.length] }, 'too-big');
    if (tooBig) return NextResponse.json({ error: tooBig, code: 'table_not_supported' }, { status: 422 });

    const TIMEOUT_MS = Math.min(10_000, Math.max(100, body?.timeout_ms ?? 3_000));

    const result = await new Promise<{ groupId: string; playerCount: number } | null | 'timeout'>((resolve) => {
      const timer = setTimeout(() => resolve('timeout'), TIMEOUT_MS);
      const payload: HostedSubmitGroupPayload = {
        game,
        tenantId: ctx.tenant.id,
        config,
        playerIds,
        callback: (r) => { clearTimeout(timer); resolve(r); },
      };
      socketEventbus.dispatch('hosted:submit_group_request', payload);
    });

    if (result === 'timeout') {
      return NextResponse.json({ error: 'Game server did not respond — is this game currently running?' }, { status: 503 });
    }
    if (result === null) {
      return NextResponse.json({ error: 'Not enough of the given playerIds are connected and free (not already in a match, queue or group)' }, { status: 409 });
    }

    return NextResponse.json(result);
  });
}