# Briefing: beta-gamer per-game rules packages

First written on 26 Dec 2026 by a claude.ai chat session, then updated the same day by a second session that had worked on archery and re-read the repo (the `bhetagamer-api-main_2.zip` state). Neither session had network, so neither could run `pnpm install`, `next build` or a live server. Anything below marked "read" was read in the code, not run on a real machine.

**How to read this file.** Every claim is tagged:

- **VERIFIED**: read in the code, or run in a test, in those sessions.
- **CHECK**: probably still true, but other developers keep changing this repo. Confirm before relying on it.
- **DECIDED**: the owner said so.
- **OPEN**: nobody has decided. Ask the owner. Do not guess.

If this file disagrees with the repo, **the repo wins**. Say so to the owner.

**Where we are heading, in one paragraph.** Every game that has rules worth sharing gets a pure, dependency-free `@beta-gamer/<game>` package that the server and every client run. The server stays the only authority for anything hidden or random. Done so far: tictactoe, connect4, chkobe (public table rules), ludo (another developer), checkers and archery. Remaining: chess (a thin helper around chess.js), fight-arena (constants and hit geometry), pool. After the packages: client integration in the apps, publishing, and fixing anything the real machines (installs, `next build`, live sockets) reveal, which no session so far has been able to run. Section 3 is the status, section 9 the plan for what is left.

## 1. The goal

This repo is the Beta Gamer game server: a Next.js custom server (`server.ts`) with Socket.IO, Supabase, Redis and pnpm (VERIFIED). Apps connect to it to play games.

The work is to pull each game's rules out into its own npm package, `@beta-gamer/<game>`, one game at a time, so the server and every client run the same rules code, the way `chess.js` does for chess. Why (DECIDED, in the owner's words): the owner hit desync bugs where the server and the UI each kept their own idea of the board. In Ludo, the server's cell numbers and the UI's drawing of the board drifted apart. With one package:

- the client works out legal moves itself, shows a move instantly, and sends it;
- the server re-checks it with the same code;
- if the server disagrees (timeout, bad connection, stale state), the client snaps back to the server's state;
- someone adding a game to their app installs a package. They never re-read or re-implement the rules.

## 2. What goes in a package, and what never does (DECIDED)

**In:** state shape, legal moves, applying a move, game result, move format, board geometry and constants, view transforms (flip/rotate), `RULES_VERSION`.

**Out, always:** sockets, matchmaking, wall-clock timers and AFK handling, rendering/assets, persistence, bots and bot bias, wallet/betting, and anything random or hidden (dice, shuffles, wind, other players' hands). A package never calls `Math.random`, `Date.now` or `new Date`; randomness and time are passed in as plain numbers (a seed, `nowMs`).

Two refinements learned from archery (VERIFIED, DECIDED by the owner for archery):

- A package may contain a **pure phase state machine** that says when a timer is due (for example `status()` returns `readyDeadline` and `shotDeadline`). The server owns the actual timers and calls the package's `applyTimeout`. The package never sets or reads a timer.
- Randomness that must be hidden until it is used (archery's per-shot secret error) is passed in as a **seed** chosen by the server and revealed in the result afterwards. The package stays deterministic.

## 3. Where things stand (as of 26 Dec 2026)

| Game | Package | Server | Notes |
| --- | --- | --- | --- |
| tictactoe | done (`packages/tictactoe`) | handler calls the package through `src/lib/games/tictactoe/move.ts`; old engine deleted | VERIFIED. The pilot. |
| connect4 | done, written by **another developer** (`packages/connect4`) | handler calls the package through `src/lib/games/connect4/move.ts`; old engine deleted | VERIFIED. |
| chkobe | done (`packages/chkobe`): public table rules only | `ChkobeEngine` stays on the server (deck, hands, shuffles, bot bias) and delegates table rules to the package. `src/lib/games/chkobe/play-step.ts` runs one play. | VERIFIED. Web client at `src/app/games/checkupcards`. The Check! penalty fix is present in `play-step.ts` (read, CHECK that its test ran). |
| ludo | exists (`packages/ludo`, has `STATUS.md`) | handlers use the package directly (`src/lib/games/ludo/actions.ts`) | **Owned by another developer. Do not touch it** (section 8). The owner said on 6 Dec that it is finished on their side. |
| checkers | **done** (`packages/checkers`, `STATUS.md` dated 5 Dec) | `src/lib/games/checkers/move.ts` matches the client's move against the server's legal moves and applies the server's own captures (the forged-captures hole is closed); old wire shape `{ from, to, captures? }` kept | VERIFIED by reading. The package's own tests ran in an earlier session (189 pass, differential 20,513 positions). **CHECK before touching:** whether `pnpm test` and `next build` pass with it, and the section 9 notes on what the owner still has to decide (D6, D7). The old section 9 description of checkers as "none yet" is obsolete. |
| archery | **done** (`packages/archery` 0.1.0, 26 Dec) | wired: `src/lib/games/archery/actions.ts` and a rewritten `socket-handlers.ts`; `ArcheryEngine.ts` deleted | VERIFIED by tests, see section 4a. Web test client at `src/app/games/archery` (also `/practice`). Not yet run against a live server. |
| chess | none yet | uses the `chess.js` npm package | Plan: a small helper package around chess.js (section 9). |
| fight-arena | none yet | realtime engine | Constants and hit geometry only (section 9). |
| pool | **built** (`packages/pool` 0.1.0, 28 Dec 2026, not published): deterministic simulation (own sin/cos/atan2), the original 8-ball rules unchanged, per-match AFK config with optional automatic shots, match record | `src/lib/games/pool/{play,record,config}.ts` and a rewritten `socket-handlers.ts`; `HeadlessPool.ts` deleted (kept in `packages/pool/reference/`) | VERIFIED by tests (`packages/pool/STATUS.md`). The web test client under `src/app/games/pool` still has its own copy of the physics. |
| football, hexgl, pilot-realtime | **out of scope** (DECIDED) | | |

Web test clients that exist in `src/app/games/`: checkupcards (chkobe), connect4, ludo, pool, tictactoe, archery (CHECK the folder; there is no checkers or chess client in this zip). Each is a Next route with `_lib/` (reducer, socket session, token) and `_components/`.

The mobile app (Expo, package name `skibag`) and the SDK front-ends (`@beta-gamer/react`, `@beta-gamer/react-native`) are **not in this repo**. Do not assume you can edit them.

## 4. The recipe for a package

Read `packages/connect4`, `packages/chkobe` and `packages/checkers` first. They are the models, and each has a `README.md`, a `STATUS.md` and a `reference/` folder. For a game whose behaviour is new on purpose, also read `packages/archery` (section 4a).

- **Location:** `packages/<game>/`. The server resolves `@beta-gamer/*` through the `paths` entry in the root `tsconfig.json` to `packages/*/src`. There is no workspace dependency and no build step to run the server or the tests (VERIFIED).
- **Layout:** `package.json` (ESM, `exports` map with a `./vectors` entry), `tsconfig.json` (covers `src` only), `tsup.config.ts`, `src/{types,rules,game,index,version}.ts`, `scripts/gen-version.mjs` (writes `RULES_VERSION` from `package.json`) and `scripts/record-vectors.ts`, `test/`, `vectors/<game>.json`, `README.md`, `STATUS.md`, `reference/`.
- **API shape:** `initialState`, `legalMoves(state, from?)`, `applyMove(state, move)` returning `{ ok: true, state, events }` or `{ ok: false, reason }`, `status(state)`, `RULES_VERSION`. Add a small chess.js-style class and view transforms where the game has them. Reasons are short machine strings.
- **State:** plain JSON only, never mutated (tests run on deeply frozen input). Package code must not import server code (`@/...`, `shared/bot-bias`, `game-engine-multi/teams`); copy the tiny pure helpers instead. Keep it safe for React Native/Hermes: no Node built-ins, no `structuredClone`, `Object.hasOwn`, `Array.prototype.at`.
- **Hidden information** stays on the server. The package covers what everyone at the table can see (chkobe is the example).
- **Determinism across JS engines:** `Math.sin`, `Math.cos`, `Math.pow`, `Math.exp`, `Math.atan2` and friends are not guaranteed to give identical last bits in V8, JavaScriptCore and Hermes. If a game needs them, ship your own implementation and use only `+ - * /` and `Math.sqrt`/`Math.floor`/`Math.imul` (all exact). Archery's `src/mathx.ts` is a worked example with a scan test that bans the other functions in `src`. This matters for pool too (section 9).

### The proof standard (this is what makes a package trustworthy)

For a game where **behaviour must be preserved** (tictactoe, connect4, chkobe, checkers, and the rest unless the owner says otherwise):

1. Keep the **original engine verbatim** in `packages/<game>/reference/`. Only import lines may change. Record the sha256 of the originals and the exact edits in `reference/README.md`.
2. A **differential test**: many seeded random games on the original engine; after **every** step the package's answer and resulting state must equal the original's. Cover the rule variants the engine can be configured with, not just the shipped rules.
3. **Vectors** recorded from the ORIGINAL engine, not from the package, so they are independent evidence. They are exported as `@beta-gamer/<game>/vectors` so other repos can run them.
4. Hand-written scenario tests for each rule, a JSON round-trip, and a no-mutation check.
5. A **mutation check**: break the code several deliberate ways, confirm the tests fail, then put it back. Do this for the package and for the server wrapper.
6. **Preserve behaviour exactly.** Oddities found in the original are pinned by a test and written in `STATUS.md` under "Observed, not changed". Never fix one silently. A behaviour change needs the owner's OK and is a major version.

### 4a. The exception: a game whose behaviour is new on purpose (archery)

Archery's shot model was redesigned with the owner (a real-archer feel: wind, string pull, hand sway, shots that go over or fall short, a ready handshake between shots). There is no old behaviour to match, so rules 1 to 3 and 6 above do not apply to the shot model. What replaced them (VERIFIED, all ran):

- the old `ArcheryEngine`, `rules.ts`, socket handlers and event bus are kept verbatim in `packages/archery/reference/` with sha256, as evidence only (no differential test);
- an **independent oracle**: `test/oracle.ts` is a separately written RK4 simulation (0.5 ms step); the package's flight must agree with it within 2 cm at the target plane (measured worst 1.6 cm);
- **vectors recorded from the package and then frozen** (`vectors/archery.json`, replayed by `test/vectors.test.ts`), so any later behaviour change shows up as a failing vector;
- property tests (more draw gives more range, tailwind, crosswind, `suggestedAim` hits the X ring for every bow, arrow and scene with sway and error removed, the secret error is bounded) and a hygiene test that scans `src` for banned APIs;
- hand tests for every phase transition and every rejection reason, plus seeded random garbage that must never throw or corrupt state.

Do the same for any future game the owner redesigns. **Ask the owner first** whether a game is "preserve" or "redesign". Do not decide that yourself.

### What archery is, so you do not have to re-derive it (VERIFIED, read from the code and tests)

- 1v1 only (DECIDED: tournaments are built above the game by the tenant). Each **end** is one arrow per player; the first shooter alternates. A new scene is generated per end (target distance and height, sideways offset, wind, sway seeds, pickup positions) and is shared by both players. The wind is the true wind: the server sends it, clients draw it faithfully and must not exaggerate it (DECIDED).
- The client sends **inputs only**: `bowId`, `arrowId`, `yawDeg`, `pitchDeg`, `draw`, `holdMs`. The package computes the flight (gravity plus quadratic drag against the wind, 10 ms steps) and the outcome: `hit` (ring and points), `over`, `short`, `low` (landed on the floor before the target), `wide`. Hand sway is public (`swayAt`); a small secret residual error comes from a per-shot `secretSeed` that the server picks and reveals after the shot.
- Phases: `awaiting_ready` then `aiming` then back to `awaiting_ready` for the other player, then `resolved`. The next shooter sends `ready` (refused with `too_early` before `minPauseMs`). `readyTimeoutMs` expiry means aiming starts anyway with no penalty. `shotClockMs` expiry fires a dud auto-shot; `maxAutoShots` in a row forfeits (config set at init; DECIDED: this config is archery-only, see section 8).
- Tie after the regulation ends goes to a **shoot-out** with harder scenes (more wind, farther target); the first extra end that changes the totals decides (DECIDED: "like a penalty match, and make the conditions harder"). A safety stop after `shootOutMaxEnds` gives a draw with no winner.
- Server (`src/lib/games/archery`): `actions.ts` is pure glue (tested in `test/archery-package.test.ts`); `socket-handlers.ts` owns one timer per room from `status()`, waits while a room is paused for a disconnect, and sends one `archery:update {events, state, rules, totals, status}` per action. Client to server: `archery:ready`, `archery:shoot`. The match state is plain JSON in `gameData.match`.
- Web client (`src/app/games/archery`): a test client with a practice mode against a bot (`PracticeSession`, no server), tested in `test/archery-client.test.ts`.

### Archery items for the owner's attention (OPEN)

- **Removed events (conflicts with section 5):** the old `archery:shoot {aimNorm, power}` and `archery:shot` events were removed on the owner's say-so ("if it is not what the package communicates, why have it?"). Section 5 says never remove a socket event. `[OWNER ANSWER, if needed: are there archery apps in the field that still send aimNorm/power or listen for archery:shot? If yes, a compatibility shim is needed.]`
- **Tenant `gameRules` keys changed:** the old keys (`sets`, `arrowsPerSet`, `targetDistance`, `rings`, `minPower`, ...) are now ignored; the new keys are `ends`, `minPauseMs`, `readyTimeoutMs`, `shotClockMs`, `maxAutoShots`, `autoShotDraw`, `shootOutMaxEnds`, `escalation`, `distanceMin/Max`, `targetHeightMin/Max`, `targetOffsetMax`, `maxWindSpeed`, `residualMaxDeg`, `minDraw`, `maxHoldMs` (see `packages/archery/README.md`). Tell tenants if any use them.
- **`rulesVersion` is not yet sent** by the archery handler in `game:started` and the reconnect payload (section 5 says to). Additive and small: add it. CHECK first.
- **Catalogue balance** (bow, arrow, sway, 0.15 degree residual, 6 ends) are first guesses; they need playtests with the owner.
- **Not run anywhere yet:** `next build` (TSX in the client was never strictly typechecked, only esbuild-parsed and run in headless Chromium in practice mode), a live two-client match through `socket-handlers.ts`, `pnpm test`, `tsup`, running on Hermes.

## 5. Server integration rules

- **Games with no hidden state:** the handler calls the package through a small testable `move.ts`. Room data holds plain JSON only (e.g. `{ board, currentPlayer }`), and the old engine file is deleted. Prove it with a parity test against a frozen copy of the old engine.
- **Games with hidden state (deck, hands, dice, wind):** keep a server-side engine class for the secret parts and delegate all public rules to the package. Prove it with a side-by-side test: the original and the new engine get identical random numbers for each operation, and the WHOLE hidden state is compared after every step. (Archery is the variant where the hidden part is only a seed per shot, so a pure `actions.ts` was enough and no engine class remains.)
- **Never rename or remove a socket event or payload field.** Apps in the field depend on them. Additive fields only. Send `rulesVersion` (the package's `RULES_VERSION`) in `game:started` and in the reconnect payload (done for tictactoe, connect4, chkobe, checkers; not archery yet). Clients that see a newer major version should stop predicting and follow the server. (Archery broke the first sentence once, by the owner's decision: see section 4a.)
- Keep any server-side helper event old apps rely on (e.g. `game:valid_moves`, `movableTokens`), derived from the package.
- Keep the stored move-record shape that `PlayerGrader` and `BotTrainer` read, unless you migrate them in the same change. Tictactoe stores `number[]`; connect4 stores `{ column, position, playerId }`.
- `test/handler-wiring.test.ts` scans every handler for the seat guard (`ownsSeat`) on the action events (`archery:shoot`, `chkobe:play`, ...). New action events need the guard (archery's `archery:ready` has it).

## 6. Pitfalls already hit (VERIFIED unless noted)

- **`gameStateManager.updateGameState(roomId, gd, ...)` builds a NEW object** (`{ ...room.gameData, ...gd }`). Anything you set on `gd` after that call is lost. This is why the chkobe Check! penalty was never charged. Set fields first, then save.
- Several engines call `Math.random` inside (ludo dice, chkobe shuffle and biased draws). To compare old and new engines, seed the same value before each operation.
- `tsx --test --test-force-exit` can exit before every result is counted, so a run can show fewer tests than exist. Run package suites without `--test-force-exit`. (The root `pnpm test` uses it for the server tests: CHECK.)
- `next build` type-checks **every** `.ts` file including tests. A stale test that imports a deleted file breaks the build (this happened with the old tic-tac-toe adapter test).
- Moves after game over: packages refuse them; some old engines accepted them. The handlers already guard on room state. Mention it in `STATUS.md` when it applies.
- Tests that compare JSON must normalise `undefined` first (`JSON.parse(JSON.stringify(x))`).
- Docs in the repo can be stale (the pool README says the client simulates shots; the server in fact simulates every shot). Trust the code.
- **A long differential run is a trap.** A 2,000-game-per-cell Ludo differential took more than 20 minutes and the owner had to stop it. Keep default test runs to a few minutes, put the big counts behind an environment variable (for example `LUDO_DIFF_GAMES`), and report which count you ran. Never block on a single foreground command for more than a few minutes.
- A driver artefact can hang a differential harness (for example removing players until only a finished one is left). If a random-game driver reports "game did not end", suspect the driver first.
- A new-behaviour package's tests are only as good as the oracle. When you write a test expectation by hand (positions, scores), check the arithmetic by running it; most early failures in the archery and ludo tests were wrong expectations, not wrong code.
- Patches for the owner: they apply with `git apply --check` first. Make a patch against **their latest zip**, not an older copy of the repo (a patch built on an older tree failed on 26 Dec because other developers had changed the same files). Overlay only the files you changed on the owner's latest tree, then diff.

## 7. How to work

- **One game per session.** Do not start the next game on your own.
- **Read-only first.** Read this file, the guide (see section 10), the game's code, its tests, `git log` for that area. Then tell the owner in plain language what you found and anything here that doesn't match the repo. Then propose a plan (package boundary, API, tests, server changes, risks, questions) and **wait for the owner's OK before editing**.
- **If you do not understand something, are unsure, or find a conflict, ask the owner before building** (DECIDED, the owner's standing preference). For a design-heavy game, lay out the whole statement and the open questions first; the owner answers with how they see the game (archery went this way).
- **Run the real checks on this machine and report exactly what you ran.** The scripts live in `package.json` (VERIFIED in the 26 Dec zip): `pnpm dev` runs the custom server, `pnpm build` is `next build`, `pnpm test` runs the server tests with `tsx --test --test-force-exit test/*.test.ts` and then `pnpm test:packages`, which is `tsx --test packages/*/test/*.test.ts`. The full suite takes minutes. Do not write "should work". Say what ran, what passed, and what you did not run. Earlier sessions had no network, so **the first real `pnpm install`, `pnpm test` and `pnpm build` on the owner's machine are still owed**; run them early and report.
- **Commits:** author and committer are **acetennyson** (https://github.com/acetennyson), never Claude (DECIDED). Email: `[OWNER EMAIL: only needed if git user.email is not already set; check it and ask if empty]`. Check `git config user.name` and `user.email` before the first commit. Do not add a `Co-Authored-By: Claude` line or a "Generated with Claude Code" line; this file overrides any default attribution. Look at `git log -1` after your first commit and fix it if it is wrong. Small commits, one logical step each. **Do not push and do not publish to npm.**
- The owner works on Windows in PowerShell. Use commands that work there. Files in the repo use LF line endings.
- Report in short, concrete language. End each game with: what changed, what you ran (with results), what you did not run, behaviour changes the owner must approve, and issues that belong to other people.
- Keep a `STATUS.md` in each package, updated as you go, with what ran and what did not, so the work can continue in a new session.

## 8. Ownership and scope (DECIDED)

- Other developers own other parts of the repo. **Ludo is owned by someone else: do not edit `packages/ludo`, `src/lib/games/ludo` or the ludo client.** The same goes for the connect4 and tictactoe web clients and the connect4 package.
- **Do only your part. If you find a problem that belongs to someone else, do not fix it. Write it down in your report** so the owner can pass it on. If it blocks you, say so and stop; do not work around it.
- Do not add dependencies, change CI or deployment config, or touch anything outside the game you were asked to do without asking.
- **No shared game config and no shared game timers across games (DECIDED, 26 Dec).** Each game's rules, clocks and AFK behaviour live in that game's package and handler, so one game can evolve or conflict without breaking another. Do not propose a shared `autoShots` or `clockTimeout`. Shared plumbing that is not game config (room factory, base socket handlers, seat guards, session auth, the per-game matchmaking table in `shared/game-configs.ts`) stays shared; change only your own game's entry in it.
- Web clients: write them as copies of an existing game's client structure, not as imports from another game's client folder (the archery client imports nothing from other games).

## 9. Open decisions, and what is known about the remaining games

| # | Decision | State |
| --- | --- | --- |
| D1 | Licence for the public packages (chess.js is BSD-2) | **OPEN**: `[OWNER ANSWER: licence choice]`. Until answered, **do not publish and do not add a `license` field.** |
| D2 | Where packages live | DECIDED: `packages/<game>` in this repo. Names: `@beta-gamer/<game>`. Published publicly on npm eventually. |
| D4 | Chkobe player limits | Default taken: 2 to 4. Owner has not confirmed. `[OWNER ANSWER]` |
| D5 | Fight-arena: mirror so a player is always on the left | Default: no mirror. `[OWNER ANSWER]` |
| D6 | Checkers: captured pieces stay on the board until the whole jump chain ends | Taken as the official rule in the package; the package STATUS says it changes nothing in practice. Owner has not formally confirmed. `[OWNER ANSWER]` |
| D7 | Checkers draw rule | The package uses a draw after 80 plies without a capture or a man move (`NO_PROGRESS_PLIES`), replacing the old "200 moves" check that never fired. Owner has not formally confirmed. `[OWNER ANSWER]` |
| D9 | Pool: implement or delete the foul rules the README lists but the code has disabled (cushion contact, called pocket, 8-ball on the break) | Default: keep today's behaviour, fix the README. `[OWNER ANSWER]` |
| D10 | Archery: removal of `archery:shoot {aimNorm, power}` and `archery:shot`, and the changed tenant `gameRules` keys | Done on the owner's instruction, but it conflicts with the "never remove an event" rule. See section 4a. `[OWNER ANSWER, if needed]` |

What is next, in a sensible order (the owner decides the order; one game per session):

1. **Verify what is already done on a real machine.** `pnpm install`, `pnpm test`, `pnpm build`, a live run of checkers and archery through the web clients. Fix what breaks, in small commits. Report anything that belongs to another developer instead of fixing it.
2. **Checkers follow-ups.** The package and server wiring exist. Re-check the points in section 3, add `rulesVersion` if missing (it is present per grep), confirm the old and new wire shapes both work, and ask the owner about D6 and D7.
3. **Archery follow-ups.** The OPEN items in section 4a, then playtest balance with the owner. Stage 9 (the real apps) needs the Expo repo, which is not here.
4. **chess, fight-arena, pool**, one per session, each after the read-only briefing and a plan the owner approves.

Notes on the remaining games, from reading the code (CHECK each against the current repo):

- **chess.** Keep `chess.js` (server pins `^1.0.0`, the app uses `1.4.0`; align them). A small helper package `@beta-gamer/chess` with chess.js as a peer dependency: normalise a move (SAN, UCI, `{from,to,promotion}`), map chess.js flags to the result and reason strings the handlers use today, clock arithmetic with elapsed time passed in, the pure part of draw-offer validation (`games/shared/multi/seat-guards.ts`), and a square flip for black.
- **fight-arena.** Constants and hit geometry only. Do **not** change gameplay while extracting. If you notice the same-tick hit-order bias (players are processed in array order), report it; fixing it needs the owner's approval.
- **pool.** The server simulates every shot (the docs say otherwise). Share constants, physics, rules and one extracted step function, plus `validateShot` and `isValidPlacement`. No client-side prediction of shots unless the physics uses only exact operations (section 4: archery shows how to ship own sin/cos and avoid the engine-dependent functions). Ask the owner whether client prediction is wanted at all.

## 10. The long guide

The owner keeps a long implementation guide ("@beta-gamer packages: implementation guide", about 20 sections, with a dated handoff log at the end). It is **not in the repo zip** that these sessions saw. `[GUIDE PATH or attachment: ask the owner to provide it if you need it; only needed if this file and the code do not answer your question]`. Treat it as history plus detail: sections 0 to 5 are the standard, sections 6 to 16 are per-game plans, and the handoff log at the end is the honest record of what was and wasn't run. Where it disagrees with this file or the code, the code wins. Per-package `STATUS.md` files (`packages/*/STATUS.md`) are the current record of each package; read the one for the game you work on.

The archery design and stage plan also exists as a Claude Doc the owner has ("@beta-gamer/archery: design and stage-by-stage implementation plan"). Its stages 0 to 7 are done; 8 is done in the repo; 9 (real apps) waits for the Expo repo.
