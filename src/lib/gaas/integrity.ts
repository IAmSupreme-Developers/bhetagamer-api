import { config } from '@/lib/config';
import { supabase } from './db';
import type { TenantIntegrity, IntegrityPlatform } from './types';

/**
 * Verifies a Play Integrity token (Android) against Google's API.
 * Returns the decoded verdict or throws on failure.
 */
async function verifyPlayIntegrity(
  token: string,
  credential: Record<string, string>
): Promise<{ isRooted: boolean }> {
  const res = await fetch(
    `https://playintegrity.googleapis.com/v1/${credential.packageName}:decodeIntegrityToken`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ integrityToken: token }),
    }
  );

  if (!res.ok) throw new Error(`Play Integrity verification failed: ${res.status}`);

  const data = await res.json();
  const verdict = data.tokenPayloadExternal;

  // App must be recognised and from Play Store
  const appRecognition = verdict?.appIntegrity?.appRecognitionVerdict;
  if (appRecognition !== 'PLAY_RECOGNIZED') {
    throw new Error(`App not recognised by Play Store: ${appRecognition}`);
  }

  // Package name must match registered credential
  if (verdict?.appIntegrity?.packageName !== credential.packageName) {
    throw new Error('Package name mismatch');
  }

  // TODO: block rooted devices if desired — currently only flagged
  const deviceVerdict = verdict?.deviceIntegrity?.deviceRecognitionVerdict ?? [];
  const isRooted = !deviceVerdict.includes('MEETS_DEVICE_INTEGRITY');

  return { isRooted };
}

/**
 * Verifies an App Attest assertion (iOS) against Apple's API.
 * Returns the decoded result or throws on failure.
 */
async function verifyAppAttest(
  token: string,
  credential: Record<string, string>
): Promise<{ isRooted: boolean }> {
  const env = process.env.NODE_ENV === 'production' ? 'appattest' : 'appattestdevelop';
  const res = await fetch(`https://${env}.apple.com/v1/assertions/${credential.bundleId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ assertion: token, clientData: '' }),
  });

  if (!res.ok) throw new Error(`App Attest verification failed: ${res.status}`);

  // TODO: block jailbroken devices if desired — currently only flagged
  // Apple does not expose a jailbreak flag directly; use heuristics if needed
  const isRooted = false;

  return { isRooted };
}

// ─── Public API ───────────────────────────────────────────────────────────────

export async function getTenantIntegrity(
  tenantId: string,
  platform: IntegrityPlatform
): Promise<TenantIntegrity | null> {
  const { data } = await supabase
    .from('tenant_integrity')
    .select('*')
    .eq('tenant_id', tenantId)
    .eq('platform', platform)
    .single();

  if (!data) return null;
  return { tenantId: data.tenant_id, platform: data.platform, credential: data.credential };
}

export async function upsertTenantIntegrity(integrity: TenantIntegrity): Promise<void> {
  const { error } = await supabase.from('tenant_integrity').upsert({
    tenant_id:  integrity.tenantId,
    platform:   integrity.platform,
    credential: integrity.credential,
  }, { onConflict: 'tenant_id,platform' });
  if (error) throw error;
}

/**
 * Verifies an integrity token for the given tenant + platform.
 * - If tenant has no integrity credential for this platform, resolves silently (optional feature).
 * - If credential exists but token is missing or invalid, throws.
 * Returns `{ isRooted }` — caller decides what to do with rooted flag.
 */
export async function verifyIntegrity(
  tenantId: string,
  platform: IntegrityPlatform,
  token: string | undefined
): Promise<{ isRooted: boolean } | null> {
  if (!config.INTEGRITY_VERIFICATION) return { isRooted: false };
  const integrity = await getTenantIntegrity(tenantId, platform);
  if (!integrity) return null; // not configured — skip

  if (!token) throw new Error('Integrity token required for this tenant');

  if (platform === 'android') return verifyPlayIntegrity(token, integrity.credential);
  if (platform === 'ios')     return verifyAppAttest(token, integrity.credential);

  throw new Error(`Unknown platform: ${platform}`);
}
