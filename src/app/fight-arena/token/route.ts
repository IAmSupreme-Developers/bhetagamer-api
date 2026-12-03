import { NextRequest, NextResponse } from 'next/server';
import { v4 as uuidv4 } from 'uuid';
import { mintSessionToken } from '@/lib/gaas/service';

/**
 * DEV-ONLY. fight-arena is a real, registered GameType now
 * (src/lib/gaas/types.ts, api/v1/sessions/route.ts's VALID_GAMES) —
 * unlike pilot-realtime, this isn't scaffolding to delete later. What
 * this route skips is real: the API-key/tenant/database flow
 * (/api/v1/sessions) that a real tenant integration would go through.
 * No tenant record or API key exists for local testing yet — this is
 * the same shortcut pilot-realtime's token route took, kept because
 * building out tenant provisioning wasn't part of what was asked for
 * this round. Replace with the real /api/v1/sessions flow once a real
 * tenant exists to test against.
 *
 * Hard-gated behind NODE_ENV !== 'production' for the same reason as
 * pilot-realtime's route — mints a validly-signed token with no API
 * key and no rate limit, fine for local dev, a real vulnerability if it
 * ever shipped live.
 */
export async function POST(req: NextRequest) {
  if (process.env.NODE_ENV === 'production') {
    return NextResponse.json({ error: 'dev-only token route' }, { status: 404 });
  }

  const body = await req.json().catch(() => ({}));
  const displayName = typeof body?.displayName === 'string' ? body.displayName : 'fighter';

  const sessionId = uuidv4();
  const tenantId  = 'dev-tenant';
  const playerId  = `fighter_${uuidv4()}`;

  const token = mintSessionToken({
    sessionId,
    tenantId,
    game: 'fight-arena',
    mode: 'test',
    matchType: 'matchmaking',
    roster: [{ id: playerId, displayName }],
    playerId,
  });

  return NextResponse.json({ token, sessionId, playerId });
}