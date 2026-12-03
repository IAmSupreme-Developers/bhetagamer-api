import { NextRequest, NextResponse } from 'next/server';
import { getTenantByApiKey, isOriginAllowed } from './service';
import { config } from '@/lib/config';
import type { Tenant, KeyType, SessionMode } from './types';

/** Mock tenant used when CONFIG_API_KEY_VERIFICATION=false */
const DEV_TENANT: Tenant = {
  id:               'dev-tenant',
  name:             'Dev Tenant',
  email:            'dev@localhost',
  liveApiKeyPrefix: 'bg_live_dev',
  testApiKeyPrefix: 'bg_test_dev',
  webhookUrl:       null,
  webhookSecret:    'dev_secret',
  allowedOrigins:   ['*'],
  theme:            {},
  plan:             'enterprise',
  isActive:         true,
  createdAt:        new Date(),
};

export interface AuthContext {
  tenant:  Tenant;
  keyType: KeyType;
  /** Resolved session mode: test key → 'test', live key → 'live' (training set explicitly by caller) */
  defaultMode: SessionMode;
}

export async function withApiKey(
  req: NextRequest,
  handler: (req: NextRequest, ctx: AuthContext) => Promise<NextResponse>
): Promise<NextResponse> {
  const auth   = req.headers.get('authorization') || '';
  const apiKey = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';

  if (!apiKey) {
    return NextResponse.json({ error: 'Missing Authorization header' }, { status: 401 });
  }

  // Offline dev mode — skip DB lookup
  if (!config.API_KEY_VERIFICATION) {
    return handler(req, { tenant: DEV_TENANT, keyType: 'live', defaultMode: 'live' });
  }

  let result;
  try {
    result = await getTenantByApiKey(apiKey);
  } catch (err) {
    console.error('[auth] owner setup failed:', err);
    return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 });
  }
  if (!result) {
    return NextResponse.json({ error: 'Invalid API key' }, { status: 401 });
  }

  const { tenant, keyType } = result;
  const origin = req.headers.get('origin');

  const skipOriginCheck = !origin || (keyType === 'test' && tenant.allowedOrigins.length === 0);

  if (!skipOriginCheck && !isOriginAllowed(tenant, origin)) {
    return NextResponse.json({ error: 'Origin not allowed for this API key' }, { status: 403 });
  }

  return handler(req, {
    tenant,
    keyType,
    defaultMode: keyType === 'test' ? 'test' : 'live',
  });
}
