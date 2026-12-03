/**
 * @/lib/gaas/owner.ts
 *
 * Single-tenant ("self-hosted") identity. Everything that used to live in
 * the `tenants` table per customer now comes from env for ONE owner:
 *
 *   GAAS_API_KEY        live API key (required)
 *   GAAS_TEST_API_KEY   test-mode API key (optional — test mode off if unset)
 *   WEBHOOK_URL         where live-session events are POSTed (optional)
 *   WEBHOOK_SECRET      signs those webhooks (required if WEBHOOK_URL is set)
 *   ALLOWED_ORIGINS     comma-separated browser origins (CORS + key origin check)
 *   OWNER_THEME         JSON PartnerTheme echoed back in session responses (optional)
 *   OWNER_NAME / OWNER_EMAIL / OWNER_ID   cosmetic + stable-id overrides
 *                       (OWNER_ID must be a UUID; set it to an existing tenants.id
 *                       to keep data from a previous multi-tenant database)
 *
 * The `tenants` table still holds one row, upserted by ensureOwnerRow(),
 * only so the tenant_id foreign keys across the schema stay valid.
 */
import { createHash, timingSafeEqual } from 'crypto';
import { supabase } from './db';
import { GAAS_JWT_SECRET } from './secrets';
import { parseOrigins } from '@/config';
import type { Tenant, KeyType } from './types';

const DEFAULT_OWNER_ID = '00000000-0000-4000-8000-000000000001';
const MIN_KEY_LENGTH = 24;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

interface OwnerConfig {
  tenant:      Tenant;
  liveHash:    string;
  testHash:    string | null;
}

let cached: OwnerConfig | null = null;

function loadOwner(): OwnerConfig {
  if (cached) return cached;

  const liveKey = process.env.GAAS_API_KEY?.trim();
  if (!liveKey) {
    throw new Error('[owner] GAAS_API_KEY is not set. Generate one with `pnpm gen-key` and put it in .env.');
  }
  if (liveKey.length < MIN_KEY_LENGTH) {
    throw new Error(`[owner] GAAS_API_KEY must be at least ${MIN_KEY_LENGTH} characters. Use \`pnpm gen-key\`.`);
  }

  const testKey = process.env.GAAS_TEST_API_KEY?.trim() || null;
  if (testKey && testKey.length < MIN_KEY_LENGTH) {
    throw new Error(`[owner] GAAS_TEST_API_KEY must be at least ${MIN_KEY_LENGTH} characters.`);
  }
  if (testKey && testKey === liveKey) {
    throw new Error('[owner] GAAS_TEST_API_KEY must differ from GAAS_API_KEY.');
  }

  const webhookUrl = process.env.WEBHOOK_URL?.trim() || null;
  let webhookSecret = process.env.WEBHOOK_SECRET?.trim() || '';
  if (webhookUrl && !webhookSecret) {
    throw new Error('[owner] WEBHOOK_SECRET is required when WEBHOOK_URL is set.');
  }
  // Column is NOT NULL; with no webhook configured the value is never used.
  if (!webhookSecret) webhookSecret = sha256(`unused-webhook-secret:${GAAS_JWT_SECRET}`);

  const ownerId = process.env.OWNER_ID?.trim() || DEFAULT_OWNER_ID;
  if (!UUID_RE.test(ownerId)) {
    throw new Error('[owner] OWNER_ID must be a UUID (tenant_id columns are uuid).');
  }

  let theme: Tenant['theme'] = {};
  const rawTheme = process.env.OWNER_THEME?.trim();
  if (rawTheme) {
    try {
      const parsed = JSON.parse(rawTheme);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
      theme = parsed;
    } catch {
      throw new Error('[owner] OWNER_THEME must be a JSON object, e.g. {"primaryColor":"#ff0000"}.');
    }
  }

  const tenant: Tenant = {
    id:               ownerId,
    name:             process.env.OWNER_NAME?.trim() || 'Owner',
    email:            process.env.OWNER_EMAIL?.trim() || 'owner@localhost',
    liveApiKeyPrefix: liveKey.slice(0, 12),
    testApiKeyPrefix: testKey ? testKey.slice(0, 12) : '',
    webhookUrl,
    webhookSecret,
    allowedOrigins:   parseOrigins(),
    theme,
    plan:             'enterprise',
    isActive:         true,
    createdAt:        new Date(),
  };

  cached = { tenant, liveHash: sha256(liveKey), testHash: testKey ? sha256(testKey) : null };
  return cached;
}

/** Throws early (call at boot) if the owner env is incomplete. */
export function assertOwnerConfig(): void {
  loadOwner();
}

export function getOwnerTenant(): Tenant {
  return loadOwner().tenant;
}

/** Constant-time check of a presented key against the env keys. */
export function matchApiKey(apiKey: string): KeyType | null {
  const { liveHash, testHash } = loadOwner();
  const h = sha256(apiKey);
  if (safeEqualHex(h, liveHash)) return 'live';
  if (testHash && safeEqualHex(h, testHash)) return 'test';
  return null;
}

let ensured: Promise<void> | null = null;

/**
 * Upserts the single owner row so tenant_id foreign keys resolve.
 * Memoized; a failed attempt is retried on the next call.
 */
export function ensureOwnerRow(): Promise<void> {
  if (ensured) return ensured;
  const { tenant, liveHash, testHash } = loadOwner();

  ensured = (async () => {
    const { error } = await supabase.from('tenants').upsert({
      id:                  tenant.id,
      name:                tenant.name,
      email:               tenant.email,
      live_api_key_hash:   liveHash,
      live_api_key_prefix: tenant.liveApiKeyPrefix,
      // test_api_key_hash is NOT NULL + UNIQUE: use an unmatchable value when no test key is set.
      test_api_key_hash:   testHash ?? sha256(`no-test-key:${tenant.id}`),
      test_api_key_prefix: tenant.testApiKeyPrefix,
      webhook_url:         tenant.webhookUrl,
      webhook_secret:      tenant.webhookSecret,
      allowed_origins:     tenant.allowedOrigins,
      theme:               tenant.theme,
      plan:                tenant.plan,
      is_active:           true,
    }, { onConflict: 'id' });
    if (error) throw error;
  })().catch((err) => {
    ensured = null;
    throw err;
  });

  return ensured;
}
