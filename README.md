# beta-gamer

Self-hosted multiplayer game backend (chess, checkers, connect4, tic-tac-toe, pool, chkobe, archery, ludo, fight-arena, football) with matchmaking, bots and webhooks. **Single owner**: one API key, all config in env. No signup, no dashboard login, no tenants.

## Setup

1. Create a Supabase project and run `script/gaas-schema.sql` in the SQL editor.
2. `cp .env.example .env` and fill in:
   - `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`
   - `GAAS_API_KEY` (generate with `pnpm gen-key`), `GAAS_JWT_SECRET` (long random string)
   - optional: `GAAS_TEST_API_KEY`, `WEBHOOK_URL` + `WEBHOOK_SECRET`, `ALLOWED_ORIGINS`
3. `pnpm install && pnpm dev` (production: `pnpm build && pnpm start`).

The app refuses to boot if `GAAS_API_KEY` is missing/short or `WEBHOOK_URL` is set without `WEBHOOK_SECRET`.

## Using the API

Every `/v1/*` call takes your key: `Authorization: Bearer <GAAS_API_KEY>`.
Bots, matchmaking config and integrity settings are managed through `/v1/bots`, `/v1/bots/matchmaking-config` and `/v1/integrity` with the same key.

- Live key → persisted sessions, webhooks fire.
- `GAAS_TEST_API_KEY` → in-memory test sessions, no webhooks.
- Keep the key server-side. Browsers calling directly must come from an origin in `ALLOWED_ORIGINS`.

Needs a long-lived Node host (Socket.IO): Render, Railway, Fly.io or a VPS, not serverless.

## Rotating the key

Change `GAAS_API_KEY` and restart. The owner row updates itself on the next request.
