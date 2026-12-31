# Runtime settings: change values without restarting a server

Status: **the api part (registry, store, cache, endpoints, tests) is built and uncommitted; no page yet, no consumer reads a setting yet, nothing applied to any database.** The bots, katika-server and dashboard parts are not started. Written 31 Dec 2026 after reading the three repos
(`bhetagamer-api`, `betagamer-bots`, `katika-server`) and the admin dashboard (`KATIKA-ADMIN`). Every number below that
says "today" was read in the code on that date; re-check it when you build.

Tags as in `CLAUDE.md`: **VERIFIED** (read in code), **DECIDED** (the owner said so), **OPEN** (ask the owner).

## 1. What this is for

The owner wants a settings page per service, with fields and a Save button, to change important values on the live system: Ludo luck mode
for seasonal events, bot thinking time, how long a player waits for a bot, AFK clocks, review depth. No `.env` edit, no
restart. (DECIDED, owner's idea, 31 Dec.)

Not goals: secrets, URLs, database or Redis addresses, ports; game rules and physics (they live in the packages and
carry `RULES_VERSION`); anything that changes a match already running.

## 2. Where things live

**Decided by the owner (31 Dec): each service has its own settings page and its own store.** No page edits another
service's settings, and no service reads another service's settings. (This replaces an earlier "one page" idea.)

**Findings (VERIFIED, read in code on 31 Dec):**

- `KATIKA-ADMIN` is a Next.js 16 app in plain JS (Tailwind, `lucide-react`). It talks only to katika-server
  (`/api/admin/*`). An admin signs in with a normal Katika account; katika-server lets in only the emails on its admin
  list (`requireAdmin`). The token stays in `sessionStorage`. Its existing `/settings` page is account settings.
- katika-server (Express, Supabase) has numbered migrations (latest today: `013`) and a `bots` table the dashboard
  already edits (difficulty, pick weight, on/off).
- bhetagamer-api is a Next.js app. Its `/v1/*` routes are protected by one owner API key (`withApiKey`,
  `GAAS_API_KEY`). It has **no admin pages and no sign-in screen** today, only API routes and the game test clients.
- betagamer-bots is a small Express server (`src/server.ts`). It has **no database, no sign-in and no pages**; its own
  comment says it is meant to be reached only by the platform's servers. It lists its live bots at `GET /bots`.

**The three setups:**

| Service | Page | Store | Sign-in | Holds (first batch) |
| --- | --- | --- | --- | --- |
| katika-server | `KATIKA-ADMIN`, new route `/runtime-settings` | Supabase table, migration `014` | the existing admin sign-in | bot-fill waits, match start and connect timeouts |
| bhetagamer-api | new page in the api app, `/admin/settings` | its own Supabase table | the owner API key, typed once, kept in `sessionStorage` for that tab, sent to `/v1/settings` | Ludo luck, Ludo AFK, matchmaking waits |
| betagamer-bots | a small page served by its own Express server, `/admin/settings` | a JSON file on disk (OPEN, below) | `BOT_SERVICE_SECRET`, typed once | think-time multipliers, review depth and rollouts |

- The three services copy the same small module (registry, validation, 10 s cache, audit). It is copied, not shared as
  a package, so each service stays independent (same stance as `CLAUDE.md` section 8).
- Each setting belongs to the service that reads it, so nothing crosses a service boundary and one service being down
  never blocks another.
- **DECIDED (owner, 31 Dec), bots store and sign-in:** the bots service has no database, and adding one would be a new
  dependency, so it uses a JSON file, and its page asks for `BOT_SERVICE_SECRET`. The api's page asks for the owner key.
  Detail: a JSON file (path from env `SETTINGS_FILE`, written to a temp file then renamed, audit as lines in a sibling
  file). If the host wipes the disk on a redeploy, values fall back to the defaults, which is safe by design.
  Alternative: store them in the api and let the bots read them over HTTP (then the bots depend on the api for settings).

## 3. Storage (same shape in each service's store)

```
runtime_settings
  key         text primary key        -- 'ludo.luck.mode'
  value       jsonb not null          -- 3, 'elo', {"min":3,"max":5}
  updated_by  text                    -- admin email from the token
  updated_at  timestamptz not null default now()

runtime_settings_audit
  id          bigserial primary key
  key         text not null
  old_value   jsonb
  new_value   jsonb
  changed_by  text not null
  changed_at  timestamptz not null default now()
  note        text
```

- A key with no row means "use the default in the registry". Saving a value equal to the default deletes the row.
- Rows are written only by the service that owns the key, through the validated endpoint. Row-level security on, grants
  to `service_role` only, like `public.bots` in katika-server `010_bots_table.sql`.
- **Nothing is applied until the owner says yes** (database rule). The api's tables and save function are in `script/runtime-settings-schema.sql`
  (a separate file, so applying it never drags along the other uncommitted change in `gaas-schema.sql`). Katika's goes into
  `database/migrations/014_runtime_settings.sql` (check the next free number). The bots service has no table: its
  store is the JSON file in section 2 (same two record shapes, one line per audit entry).

## 4. The registry (the heart of it)

One TypeScript module per service lists every editable setting. The page is built from this list; a key that is not in
the list cannot be read or written. Nothing else is editable.

```ts
type SettingDef = {
  key: string;                 // 'bots.thinkTimeMultiplier.chess'
  service: 'api' | 'bots' | 'katika';
  group: string;               // page section
  label: string; help: string; // shown on the page
  type: 'int' | 'number' | 'bool' | 'enum' | 'text' | 'range';   // range = { min, max }
  default: unknown;            // MUST equal today's value in code (see section 9)
  min?: number; max?: number; step?: number; options?: string[]; unit?: 's' | 'ms' | '%' | 'x';
  appliesTo: 'next-match' | 'next-read' | 'live';   // told to the admin next to the field
  risk?: 'money' | 'fairness';                      // asks for a typed reason and a second click
};
```

`validate(key, value)` rejects anything outside type, range or options and returns a short reason. A save with any bad
field saves nothing (all or nothing).

## 5. Reading, saving, caching

- **Read:** `getSetting(key)` is synchronous and reads an in-memory copy. The copy refreshes every **10 s**
  (all saved rows are read: the table is tiny, and this way a row that was removed is seen to be gone). Until the first load, and whenever the store cannot be reached,
  it returns the last known value, else the registry default. A settings outage never stops a game.
- **Save:** `PATCH` validates, writes the rows and the audit rows in one transaction, and updates the writing
  service's own copy at once. If the service runs as more than one process or instance, the others see it within
  10 s. (Later, optional: Redis publish for instant.)
- **Race between two admins:** the page sends the `updated_at` it loaded for each changed key. If a key changed since,
  the save answers 409 and the page shows the new value. No silent overwrite.
- **What a running match sees:** values that `appliesTo: 'next-match'` are read once at match start and kept in the
  match's `gameData` (the way `botBias` is today), so a save never changes a match already running.

## 6. Endpoints

Every service exposes the same three calls, each with its own sign-in:

| Call | Does |
| --- | --- |
| `GET <base>/settings` | The registry entries for that service with current value, default, `updated_at`, `updated_by`. |
| `PATCH <base>/settings` | Body `{ changes: { key: { value, expectedUpdatedAt } }, changedBy, note? }`. All or nothing. 422 lists each bad key with a reason. 409 on a stale key. |
| `GET <base>/settings/audit?limit&before` | Newest changes first. |

`<base>` is `/v1` on the api (owner key header), `/api/admin` on katika-server (admin token, `changedBy` taken from
the token), and `/admin` on the bots service (secret header). On the api and the bots, `changedBy` is the name the page
sends, which the key holder is trusted to give.

**Actions** are not values (for example "disconnect bot 43"). They are a separate short list on the service that owns
them, shown on that service's page and written to the same audit. For the bots: listing live bots exists today
(`GET /bots`); a disconnect action is new. Only listed actions exist.

## 7. The pages

Three pages, one layout, so they feel the same. Sections by `group`, one control per type with its unit, a tag for
`appliesTo` ("next match", "within 10 s"), changed fields marked, a bar "N fields changed, not saved" with Discard and
Save, the server's reason under a bad field, a 409 that reloads the field and says who changed it, a confirm dialog with a
one-line reason for `risk` fields, and a "Recent changes" panel from the audit call.

- **katika-server's page:** in `KATIKA-ADMIN`, built like `src/app/bots/page.js` (`useApi`, `Toast`, `States`,
  `ui/styles`), with a sidebar entry. **Before writing any code there:** `KATIKA-ADMIN/AGENTS.md` says its Next.js has
  breaking changes and the guide in `node_modules/next/dist/docs/` must be read first.
- **The api's page:** a Next route in the api app. It first shows a field for the owner key; after that it lists the
  settings. Read the Next.js version in that repo and its docs before writing it. No Tailwind is assumed.
- **The bots' page:** one HTML file with a little script, served by Express. It asks for `BOT_SERVICE_SECRET` once, and
  also shows the live bots with the Disconnect action.

## 8. Ludo luck mode (the first seasonal switch)

Today (VERIFIED): the server rolls every die (`src/lib/games/ludo/dice.ts`). A bot's roll is nudged toward the best
value with probability `favorableOutcomeProbability` (`shared/bot-bias.ts`): easy 0, medium 0.20 to 0.50, hard 0.50 to
0.80, by Elo between 400 and 2000. Humans are never nudged.

Decided by the owner on 31 Dec 2026: **bots follow the mode; the mode applies to all matches, announced to players;
the mode to run is `catchup`, switched on by the owner after launch (it ships `off`); catch-up and same-for-all mean what is written below.**

Settings (all `appliesTo: 'next-match'`, `risk: 'fairness'`):

| Key | Type | Default |
| --- | --- | --- |
| `ludo.luck.mode` | enum `off`, `elo`, `catchup`, `random`, `equal` | `off` (today's behaviour). The owner switches the saved value to `catchup` from the page after launch (DECIDED, 31 Dec: "off first, then switch") |
| `ludo.luck.basePct` | range | `{ min: 3, max: 5 }` |
| `ludo.luck.humanMultiplier` | range | `{ min: 1, max: 5 }` |
| `ludo.luck.mediumBotMultiplier` | range | `{ min: 1, max: 4 }` |
| `ludo.luck.hardBotMultiplier` | range | `{ min: 4, max: 10 }` |
| `ludo.luck.equalMultiplier` | number | `1` |
| `ludo.luck.capPct` | number | `60` |
| `ludo.luck.bannerText` | text | empty (the app then shows the mode's own label) |

Meaning:

- `off`: exactly today's behaviour (bots by today's bands 0.20 to 0.50 and 0.50 to 0.80, humans plain). This is the
  setting to return to if the owner wants the old behaviour back.
- For every other mode, a seat's chance of a nudged roll = `basePct` picked by the seat's Elo inside its range, times the
  seat's multiplier, capped at `capPct`. "Nudged" means the server picks the best value for the roller as today, instead
  of a plain roll (a plain roll can still land on a good number).
- **Bots follow the mode** (DECIDED): easy 1, medium and hard inside their multiplier ranges by Elo. So with any mode
  other than `off`, bots are no longer far luckier than humans.
- Human multiplier by mode (DECIDED): `elo` rises with Elo across 1 to 5; `catchup` falls with Elo across 5 to 1, so the
  weaker player gets more help; `random` is drawn once per human at match start and stored in `gameData`; `equal` gives
  every human in the match the same `equalMultiplier`.
- **All matches, announced** (DECIDED). Every Ludo match in the Katika app has a stake today, so this includes staked
  matches. `game:started` and the reconnect payload carry the active mode and its banner text (additive field, no event
  renamed), and the app shows them, so players are told. The mode and each seat's multiplier go into the match record so a
  dispute can be checked.
- Katika can still override per match through `gameRules.luck` (same path as `placesPaid`); precedence is
  `gameRules.luck`, then the saved setting, then the registry default (`off`).
- **Launch plan (DECIDED: off first, then switch):** the registry default is `off`, so the first deploy changes nothing for
  players, and so does a settings outage or a store that has never loaded (a missing store must never switch a fairness
  mode on by itself). When the owner is ready, they save `ludo.luck.mode = catchup` on the api page with a note, and
  announce it; the app banner appears on the next matches. Going back is saving `off`. If the owner later wants `catchup`
  as the permanent default, that is a code change to the registry default and its pinning test, not a page change.

**Ownership (CLAUDE.md section 8):** `src/lib/games/ludo` and `shared/bot-bias.ts` belong to other people. The change list
for them: `chooseDie` takes a resolved `luck` object instead of reading `botBias` only; `socket-handlers.ts` resolves it
at match start next to `resolveBotBias` and stores it in `gameData`; `bot-bias.ts` reads its bands from settings with the
same defaults. Hand this section over as it stands; do not edit those files from this task.

## 9. First batch and later batch

Defaults below were read in code on 31 Dec 2026 (VERIFIED). A test (section 11) must fail if a default drifts from its code.

**First batch**

| Key | Service | Default today | Where read |
| --- | --- | --- | --- |
| `ludo.luck.*` | api | section 8 | `ludo/dice.ts`, `shared/bot-bias.ts` |
| `ludo.afk.rollTimeoutMs` | api | 15,000 (allowed 5,000 to 300,000) | `ludo/afk.ts` |
| `matchmaking.<game>.groupWaitMs`, `.lobbyWaitMs` | api | 15,000 and 10,000 for all ten games (allowed 1,000 to 60,000, the existing `BOUNDS`; a tenant's request can still override) | `shared/game-configs.ts` |
| `botFill.waitMs` | katika | 5,000 | `testServer/botFill.js` |
| `botFill.timeoutMs` | katika | 30,000 | `testServer/botFill.js` |
| `<game>.matchStartTimeoutMs`, `.connectTimeoutMs` | katika | ludo: 30,000 and 30,000 (read the rest per game) | each `*MatchTracker.js`, today env |
| `bots.thinkTimeMultiplier.<game>` | bots | 1 | one number scales the per-difficulty `THINK_MS` / `SHOT_MS` tables |
| `reviews.<game>.depth` / `.rollouts` / `.nodeBudget` | bots | checkers 7 (2 to 9), chess 12 (6 to 18), ludo and chkobe 60 (16 to 300), connect4 600,000 (20,000 to 5,000,000) | `*Analysis.ts` |

**Later batch** (each needs a careful look first): disconnect wait (60,000 in `socket-base.ts`, `socket-wiring.ts`, chess);
AFK for chkobe 120 s / 90 s, connect4 90 s / 30 s, tictactoe 60 s / 20 s; chkobe start countdown 15,000;
webhook timeout and retries (env today); stuck-bet minutes (45) and sweep (5 min); rate limiters (read the `max` values
when you build); report window (14 days) and cap (10 a day); `places paid` default 1 and maximum 3; rating constants
(start 1200, K 32 and 16, settled after 30 games).

**Do not make editable:** secrets, URLs, ports, `INSTANCE_ID`, Supabase and Redis settings, `OWNER_*`, `NODE_ENV`,
`STOCKFISH_PATH`, R2 keys, game rules and physics, page-size and file-size caps.

**Coupling to handle:** the app's "opponent lost connection" notice ends after 65 s because the server waits 60 s
(`lib/opponentOffline.ts`). If the disconnect wait becomes editable, the server must send the value to the app, or the
app's limit must be raised above the largest allowed value.

## 10. Safety

- Only an admin on katika-server's list can open the page. Every change is audited with who, when, old, new, and a note.
- Every value is validated against the registry on the server. The page's checks are only for convenience.
- `risk` fields need a reason. Money and rating settings stay in the later batch until the owner asks.
- No secret is ever stored, returned, or logged by this system.
- A settings failure never stops a game: last known value, else default.
- A value that makes no sense (a timeout of 0) cannot be saved: ranges are enforced in the registry, with the same limits
  the code already enforces (for example Ludo's 5 s to 300 s).

## 11. Tests and proof (follow the proof standard in `CLAUDE.md`)

1. Registry test per service: every default passes its own validation; every entry has a label, help, unit and range.
2. **Default equals code:** each first-batch default is compared with the real constant it replaces (imported, not copied). `ludo.luck.mode` defaults to `off`, which equals today's behaviour, and a separate test pins that.
   Changing the constant or the default fails the test.
3. Validation tests: wrong type, out of range, unknown key, and a mixed save (one good, one bad) saves nothing.
4. Cache tests with a fake clock: a save shows in the same service at once and in another within 10 s; a dead store keeps
   the last value; a never-loaded store gives the default.
5. Audit test: one row per changed key, with the admin's email; none for a refused save.
6. Race test: a stale `expectedUpdatedAt` gives 409 and changes nothing.
7. Ludo: with `mode: off` the dice are identical to today for the same seeded random numbers (differential against the
   current `chooseDie`); each other mode has hand-checked cases for the chance of a nudge.
8. A running match keeps its luck after a save (read once at start).
9. Mutation checks on the registry, the cache and the consumers: break each, see a test fail, put it back.
10. Each page: run it, open it, change a value, save, see it in the audit, and see the service use the new value.
    Report exactly what ran, per service.
    Report exactly what ran.

## 12. Stages (small commits, nothing pushed, nothing published)

Each service is independent, so the order follows value. Ludo luck is first because the owner wants it for events.

1. Owner answers the OPEN items below.
2. **api:** registry, store, endpoints and tests, then the page. Nothing reads the settings yet.
3. **api:** move the Ludo AFK and matchmaking consumers over, each with its "default equals code" test.
4. **Ludo luck:** hand section 8 to the Ludo owner; the Katika app shows the banner after that. Then, as its own step on the owner's word: save `catchup` on the api page, with a note, and announce it.
5. **katika-server and `KATIKA-ADMIN`:** registry, store, endpoints, page; then the bot-fill and timeout consumers.
6. **bots:** registry, file store, endpoints, page; then the think-time and review consumers.
7. Apply the two database migrations (api and katika-server) on the owner's yes, then a live check of each page.

## 13. Open questions for the owner

1. ~~Bots store~~ DECIDED: a JSON file on disk.
2. ~~Sign-in~~ DECIDED: the api's page asks for the owner key, the bots' page for `BOT_SERVICE_SECRET`.
3. ~~Luck decisions~~ DECIDED (section 8): bots follow the mode, all matches announced, ship `off` then switch to `catchup`, meanings as written.
4. May the first-batch Katika values stop reading env (env stays as the fallback default for one release)?
5. Instant propagation inside a service (Redis publish) now or later?
6. Apply the table changes to the live database: **needs an explicit yes**.
