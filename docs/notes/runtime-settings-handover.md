# Runtime settings: what is built, how to try it, how to switch it on

Written 31 Dec 2026. The design and the owner's decisions are in `runtime-settings.md` (same folder). This file is the checklist.
Nothing has been pushed or published, and **no database has been changed**.

## 1. What exists, per repo

| Repo | What was added | Where to look |
| --- | --- | --- |
| bhetagamer-api | The settings registry, store, cache, `GET/PATCH /v1/settings`, `GET /v1/settings/audit`, and the page `/admin/settings` (owner key). Ludo luck (ships `off`), Ludo roll time, matchmaking waits. | `src/lib/settings`, `src/app/v1/settings`, `src/app/admin/settings`, `script/runtime-settings-schema.sql` |
| katika-server | Same service for Katika's own values, `GET/PATCH /api/admin/settings`, `GET /api/admin/settings/audit` (admins only, your login is recorded). The nine match trackers and bot fill now read their timeouts from it. | `src/services/runtimeSettings`, `src/controllers/runtimeSettingsController.js`, `database/migrations/014_runtime_settings.sql` |
| KATIKA-ADMIN | The page `/runtime-settings` and a sidebar entry. | `src/app/runtime-settings/page.js`, `src/lib/settingsDraft.js` |
| betagamer-bots | Same service on a JSON file, the page `/admin/settings` (service key) with a Disconnect button for live bots. Bot think times and review depths read from it. | `src/settings`, `test/settings.ts` |

Each service has its own page and its own store. A setting lives where the code that reads it lives.

## 2. What each page changes (nothing changes until you save something)

- **Game server page** (`/admin/settings`): `ludo.luck.*` (saved only: **no code reads them yet**, see section 6), `ludo.afk.rollTimeoutMs` and the matchmaking waits (saved only: not read yet either).
- **Katika dashboard** (`/runtime-settings`): `botFill.waitMs` (default 5000), `botFill.timeoutMs` (30000), and per game `connectTimeoutMs` and `matchStartTimeoutMs` (30000 each; the old `<GAME>_*_TIMEOUT_MS` env variables still set the starting value). These ARE used already.
- **Bots page** (`/admin/settings`): `bots.thinkMultiplier.<game>` (1 = as today) and the review depths and doubts. These ARE used already.

## 3. Switch it on (your steps, in this order)

1. **Katika database:** open Katika's Supabase SQL editor and run `katika-server/database/migrations/014_runtime_settings.sql` once.
2. **Game server database:** open the Beta Gamer Supabase SQL editor and run `bhetagamer-api/script/runtime-settings-schema.sql` once.
   (Until you do, each page opens but says the store is not reachable, and everything keeps its defaults: that is safe.)
3. **Restart** the three services so they load the new code: the game server, katika-server, the bots service.
   Optional for the bots: `SETTINGS_FILE` in its `.env` (default `data/settings.json`; the folder is git-ignored).
4. **Ludo pack:** upload the contents of `C:\l\k\r2-upload\ludo\` to your R2 bucket, then `manifest.json` last. Until then Ludo shows "isn't published yet".
5. Reload the app (Metro). A release build needs a rebuild to carry the Ludo, dice and opponent-notice fixes.

Not run for you: the `game_records_game_check` change in `script/gaas-schema.sql` (ludo and archery in the allowed games). It is still uncommitted and still waits for your yes.

## 4. Where to look

| Page | Address | Sign in with |
| --- | --- | --- |
| Game server | `http://localhost:2500/admin/settings` (your game server's own address) | the owner key (`GAAS_API_KEY`) |
| Katika dashboard | your KATIKA-ADMIN address, `/runtime-settings` | your admin login, as for the other pages |
| Bots | `http://localhost:4100/admin/settings` (the bots service's own address) | `BOT_SERVICE_SECRET` |

## 5. A quick test of each

- **Katika:** change "Wait before a bot joins" to 15000 and save. Start a match alone: the bot should now take about 15 s to appear instead of 5 s. Put it back with "Use the default".
- **Bots:** set the chess multiplier to 3 and save; a chess bot's next move takes about three times as long. The file `data/settings.json` appears, with `settings.audit.jsonl` next to it.
- **Game server:** change the Ludo roll time and save. Open "Recent changes": your entry is there. (The game does not read it yet.)
- On every page: change a value, then change the same one from a second tab and save in the first: you should be told someone else changed it.

## 6. Not done (and why)

- **Ludo luck is saved but not used.** The dice code (`src/lib/games/ludo/dice.ts`, `shared/bot-bias.ts`) belongs to another developer. Section 8 of `runtime-settings.md` is the exact change list for them. The app banner comes after that.
- **Ludo roll time and matchmaking waits** are also still read from their old constants (`ludo/afk.ts`, `shared/game-configs.ts`, not mine).
- **Settings changed while a match runs** do not change that match (Ludo luck will be read once at match start).
- The SQL scripts and the real routes have not been run against your real databases. The save function is tested only through a fake client and by reading it.

## 7. Push

Nothing is pushed. Every repo has its commits ready; only files that hold secrets were left out on purpose:
`katika-server/.env`, `katika-server/src/config/botlist.js`, `betagamer-bots/.env`, the app's `constant/config.ts`, and the api's `script/gaas-schema.sql` (yours).

Any order works for the services: none needs another's new code to start, and Katika works with or without the table. The one link: the dashboard page `/runtime-settings` needs the new katika-server running, or it shows an error.

## 8. Going back

- A single value: press "Use the default" and save. That removes the saved value.
- A whole feature: `git revert` its commit. The tables are harmless to leave in place.
