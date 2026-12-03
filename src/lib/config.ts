/**
 * @/lib/config.ts
 *
 * Central feature-flag config for Beta Gamer.
 * Toggle these to work offline / without a live Supabase instance.
 *
 * All flags default to the production-safe value (true / strict).
 * Set to false during offline development to bypass DB/network checks.
 */

const IS_DEV = process.env.NODE_ENV !== 'production';

export const config = {

  // ─── API key & auth ───────────────────────────────────────────────────────

  /**
   * Verify the Bearer token against GAAS_API_KEY / GAAS_TEST_API_KEY.
   * false → any non-empty Bearer token is accepted (local dev/tests only).
   */
  API_KEY_VERIFICATION: envBool('CONFIG_API_KEY_VERIFICATION', true),

  // ─── Database ─────────────────────────────────────────────────────────────

  /**
   * Persist game sessions to Supabase (sessions_* tables).
   * false → sessions live in-memory only (same as test-key mode).
   */
  DB_SESSIONS: envBool('CONFIG_DB_SESSIONS', true),

  /**
   * Write webhook delivery records to Supabase.
   * false → webhooks are still dispatched but not logged to the DB.
   */
  DB_WEBHOOKS: envBool('CONFIG_DB_WEBHOOKS', true),

  /**
   * Write usage events to Supabase (usage_events table).
   * false → usage is not metered.
   */
  DB_USAGE: envBool('CONFIG_DB_USAGE', true),

  /**
   * Read/write bot config and game records from Supabase.
   * false → bot fallback is disabled, matchmaking bots use in-memory botlist only.
   */
  DB_BOTS: envBool('CONFIG_DB_BOTS', true),

  // ─── Webhooks ─────────────────────────────────────────────────────────────

  /**
   * Actually deliver webhooks to tenant endpoints.
   * false → webhook dispatch is a no-op (events are not sent).
   */
  WEBHOOK_DELIVERY: envBool('CONFIG_WEBHOOK_DELIVERY', true),

  // ─── Integrity ────────────────────────────────────────────────────────────

  /**
   * Verify device integrity tokens (Play Integrity / DeviceCheck).
   * false → integrity checks always pass.
   */
  INTEGRITY_VERIFICATION: envBool('CONFIG_INTEGRITY_VERIFICATION', true),

} as const;

/** Read a boolean from env, falling back to `defaultVal`. */
function envBool(key: string, defaultVal: boolean): boolean {
  const val = process.env[key];
  if (val === undefined) return defaultVal;
  return val !== 'false' && val !== '0';
}

// ─── Convenience offline preset ───────────────────────────────────────────────
// Add to your .env:
//   CONFIG_API_KEY_VERIFICATION=false
//   CONFIG_DB_SESSIONS=false
//   CONFIG_DB_WEBHOOKS=false
//   CONFIG_DB_USAGE=false
//   CONFIG_DB_BOTS=false
//   CONFIG_WEBHOOK_DELIVERY=false
//   CONFIG_INTEGRITY_VERIFICATION=false
