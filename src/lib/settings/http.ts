import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { getSettings } from './index';
import { withoutOwnOrigin } from './origin';
import type { SettingsService } from './service';

/**
 * The settings page is for the owner only: a live key (not the test key) is required, on top of the key check every
 * /v1 route does. The page's own origin is let through the origin check (see origin.ts). Kept in one place so the
 * three routes cannot differ.
 */
export function ownerOnly(
  req: NextRequest,
  run: (service: SettingsService, req: NextRequest) => Promise<{ status: number; body: unknown }>,
): Promise<NextResponse> {
  return withApiKey(withoutOwnOrigin(req), async (req, ctx) => {
    if (ctx.keyType !== 'live') return NextResponse.json({ error: 'Settings need the live API key' }, { status: 403 });
    const out = await run(await getSettings(), req);
    return NextResponse.json(out.body, { status: out.status });
  });
}
