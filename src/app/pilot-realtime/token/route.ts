import { NextRequest, NextResponse } from 'next/server';
import { v4 as uuidv4 } from 'uuid';
import { mintSessionToken } from '@/lib/gaas/service';
import type { GameType } from '@/lib/gaas/types';

/**
 * DEV-ONLY. Mints a session token directly for the pilot-realtime
 * scaffolding, skipping the real /api/v1/sessions flow (API key,
 * tenant, database, VALID_GAMES check) entirely.
 *
 * mintSessionToken() IS the same signing function every real game's
 * token goes through (src/lib/gaas/service.ts) — this route doesn't
 * duplicate or weaken that signing logic, it just skips the commercial
 * onboarding steps around it, which don't exist for throwaway pilot
 * scaffolding and shouldn't be built for it either.
 *
 * Hard-gated against NODE_ENV === 'production' — this route mints a
 * validly-signed token for anyone who calls it, with no API key and no
 * rate limit. That's fine for local testing, genuinely dangerous if it
 * ever shipped live: it would let anyone mint a working session token
 * without a tenant's credentials at all. Delete this whole route
 * (and src/app/pilot-realtime/, and pilot-realtime/socket-handlers.ts's
 * call site in server.ts if you added it there) once the real-time
 * track has an actual game — this was always scaffolding to prove the
 * pipe, not something to carry into a real deployment.
 *
 * 'pilot-realtime' cast to GameType for the same reason noted in
 * pilot-realtime/socket-handlers.ts — not a real registered game type,
 * deliberately not added to that union for scaffolding.
 */
export async function POST(req: NextRequest) {
  if (process.env.NODE_ENV === 'production') {
    return NextResponse.json({ error: 'pilot-realtime scaffolding is dev-only' }, { status: 404 });
  }

  const body = await req.json().catch(() => ({}));
  const displayName = typeof body?.displayName === 'string' ? body.displayName : 'pilot';

  const sessionId = uuidv4();
  const tenantId  = 'pilot-dev-tenant';
  const playerId  = `pilot_${uuidv4()}`;

  const token = mintSessionToken({
    sessionId,
    tenantId,
    game: 'pilot-realtime' as GameType,
    mode: 'test',
    matchType: 'matchmaking',
    roster: [{ id: playerId, displayName }],
    playerId,
  });

  return NextResponse.json({ token, sessionId, playerId });
}