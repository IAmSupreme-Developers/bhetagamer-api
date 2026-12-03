/**
 * @/lib/gaas/secrets.ts
 *
 * Central place to read required secrets from env.
 *
 * Before this file existed, `GAAS_JWT_SECRET || 'dev_secret_change_me'`
 * was copy-pasted across several files. If you
 * forgot to set the real env var anywhere, that copy silently signed and
 * verified real tokens with a hardcoded string sitting in this repo's
 * source history — no error, no warning, just a working-looking app that
 * anyone could forge a session or game token for.
 *
 * `requireSecret()` makes that failure loud instead of silent:
 *   - production (`NODE_ENV=production`): missing env var → throw at
 *     startup. The app refuses to boot rather than boot insecurely.
 *   - anywhere else (local dev, tests): missing env var → fall back to
 *     the dev string, but log a warning so it's not a silent surprise
 *     when you go to deploy.
 */
function requireSecret(envVar: string, devFallback: string): string {
  const val = process.env[envVar];
  if (val) return val;

  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      `[secrets] ${envVar} is not set. Refusing to start in production with ` +
      `a guessable fallback secret — set ${envVar} in your environment.`
    );
  }

  console.warn(
    `[secrets] ${envVar} not set — using an insecure development-only fallback. ` +
    `This is fine for local dev, but the app will refuse to start in production ` +
    `until ${envVar} is set for real.`
  );
  return devFallback;
}

/** Signs and verifies short-lived game session / spectator tokens. */
export const GAAS_JWT_SECRET = requireSecret('GAAS_JWT_SECRET', 'dev_secret_change_me');

/**
 * Shared secret the external bot-hosting service (betagamer-bots) presents
 * over the socket handshake — see session-auth.ts's attachSessionAuth — to
 * prove "this connection really is our bot", which in turn lets ludo/chkobe
 * bias dice rolls / card draws by the bot's own declared difficulty.
 *
 * Deliberately NOT run through requireSecret() like GAAS_JWT_SECRET above:
 * that helper is for secrets that must ALWAYS be set (refuses to boot in
 * production otherwise). Running bots at all is optional — most
 * deployments may never set this — so an unset BOT_SERVICE_SECRET should
 * just mean "the bot-bias feature is inert", not "the app won't start".
 */
export const BOT_SERVICE_SECRET = process.env.BOT_SERVICE_SECRET || null;
