import { NextRequest, NextResponse } from 'next/server';
import { withApiKey } from '@/lib/gaas/middleware';
import { upsertTenantIntegrity } from '@/lib/gaas/integrity';
import type { IntegrityPlatform } from '@/lib/gaas/types';

const VALID_PLATFORMS: IntegrityPlatform[] = ['android', 'ios'];

const REQUIRED_FIELDS: Record<IntegrityPlatform, string[]> = {
  android: ['packageName', 'googleCloudProjectNumber'],
  ios:     ['bundleId', 'teamId'],
};

// PUT /api/v1/integrity
// Registers or replaces the integrity credential for a platform (1 per platform per tenant).
// Body: { platform: 'android' | 'ios', credential: { ... } }
export async function PUT(req: NextRequest) {
  return withApiKey(req, async (req, ctx) => {
    const body = await req.json().catch(() => null);

    if (!body?.platform || !VALID_PLATFORMS.includes(body.platform)) {
      return NextResponse.json({ error: `platform must be one of: ${VALID_PLATFORMS.join(', ')}` }, { status: 400 });
    }

    const required = REQUIRED_FIELDS[body.platform as IntegrityPlatform];
    const missing  = required.filter(f => !body.credential?.[f]);
    if (missing.length) {
      return NextResponse.json({ error: `Missing credential fields: ${missing.join(', ')}` }, { status: 400 });
    }

    await upsertTenantIntegrity({
      tenantId:   ctx.tenant.id,
      platform:   body.platform,
      credential: body.credential,
    });

    return NextResponse.json({ ok: true, platform: body.platform });
  });
}
