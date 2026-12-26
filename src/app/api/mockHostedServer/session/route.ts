import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import { createSession } from '@/lib/gaas/service';
import { getOwnerTenant } from '@/lib/gaas/owner';
import type { GameType, MatchType } from '@/lib/gaas/types';

/**
 * Mock "hosted server" (stands in for a tenant's own backend).
 *
 * A real integration calls POST /v1/sessions from its backend with the secret API key and hands the player token
 * to the browser. This route does that step for you so you can open a live game without pasting tokens by hand:
 *
 *   POST /api/mockHostedServer/session   body (all optional): { game, matchType, displayName }
 *        -> 201 { sessionId, sessionToken, playerId, redirectUrl, ... }
 *   GET  /api/mockHostedServer/session?game=tictactoe&matchType=matchmaking&name=Ado
 *        -> 302 redirect straight to the game page (matchmaking starts there)
 *
 * It mints tokens with NO API key, so it is OFF in production unless MOCK_HOSTED_SERVER=true is set.
 * Sessions are created in test mode (in memory, no database rows, no webhooks).
 */

/** Games that have a web client page under /games/<page>/<token>. */
const GAME_PAGES: readonly GameType[] = ['tictactoe', 'ludo', 'connect4', 'checkers', 'chkobe', 'archery'];
/** A game's page is named after the game unless it is listed here: chkobe's page is /games/checkupcards. */
const PAGE_NAMES: Partial<Record<GameType, string>> = { chkobe: 'checkupcards' };
const MATCH_TYPES: readonly MatchType[] = ['matchmaking', 'bot'];

function enabled(): boolean {
  return process.env.NODE_ENV !== 'production' || process.env.MOCK_HOSTED_SERVER === 'true';
}

type Input = { game?: unknown; matchType?: unknown; displayName?: unknown };

async function mint(input: Input) {
  const game = (input.game ?? 'tictactoe') as GameType;
  if (!GAME_PAGES.includes(game)) {
    return { error: `game must be one of: ${GAME_PAGES.join(', ')}`, status: 400 as const };
  }
  const matchType = (input.matchType ?? 'matchmaking') as MatchType;
  if (!MATCH_TYPES.includes(matchType)) {
    return { error: `matchType must be one of: ${MATCH_TYPES.join(', ')}`, status: 400 as const };
  }

  const playerId = `mock_${randomUUID().slice(0, 8)}`;
  const name = typeof input.displayName === 'string' ? input.displayName.trim().slice(0, 40) : '';
  const displayName = name || `Guest-${playerId.slice(-4)}`;

  const { session, tokens } = await createSession(
    getOwnerTenant(),
    game,
    [{ id: playerId, displayName }],
    'test',
    matchType,
    'test', // in-memory session: works without Supabase
  );

  const sessionToken = tokens[playerId];
  return {
    status: 201 as const,
    body: {
      sessionId: session.id,
      sessionToken,
      playerTokens: tokens,
      playerId,
      expiresIn: 300,
      game,
      matchType,
      players: session.players,
      redirectUrl: `/games/${PAGE_NAMES[game] ?? game}/${encodeURIComponent(sessionToken)}`,
    },
  };
}

function fail(err: unknown) {
  console.error('[mockHostedServer] session failed:', err);
  return NextResponse.json(
    { error: err instanceof Error ? err.message : 'Could not create a session' },
    { status: 500 },
  );
}

const disabled = () => NextResponse.json({ error: 'Not found' }, { status: 404 });

export async function POST(req: NextRequest) {
  if (!enabled()) return disabled();
  try {
    const body = (await req.json().catch(() => ({}))) as Input;
    const result = await mint(body && typeof body === 'object' ? body : {});
    if ('error' in result) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return fail(err);
  }
}

export async function GET(req: NextRequest) {
  if (!enabled()) return disabled();
  try {
    const q = req.nextUrl.searchParams;
    const result = await mint({
      game: q.get('game') ?? undefined,
      matchType: q.get('matchType') ?? undefined,
      displayName: q.get('name') ?? undefined,
    });
    if ('error' in result) return NextResponse.json({ error: result.error }, { status: result.status });

    const url = req.nextUrl.clone();
    url.pathname = result.body.redirectUrl;
    url.search = '';
    return NextResponse.redirect(url, { status: 302, headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
  } catch (err) {
    return fail(err);
  }
}
