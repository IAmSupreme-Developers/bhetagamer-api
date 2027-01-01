# Per-game playbook: what to do for every game, so nobody has to ask

Written 27 Dec 2026 from the work done on **tictactoe, connect4 and checkers** (all three finished and live-tested). The owner asked for this
so the same steps are followed for each game WITHOUT asking which scope to use. `match-origin-and-abort.md` is the log of what was done;
this file is the checklist.

## Rule for whoever uses this (Claude or a person)

- **Do every step below for the next game. Do not ask which scope.** Start with the read-only review (step 0), then build.
- **Ask the owner only for:** publishing to npm; the licence (D1); anything that changes a game's rules or what a player sees as a result;
  anything touching **Ludo** (owned by another developer) or a package/client the owner has not released to you; committing or pushing;
  restarting the owner's own servers; any run that would move real money to a winner or loser.
- Never use a password. Never print an API key. The test account is described in step 7.
- Commits: author acetennyson, no Claude line, no push. The owner commits.

## Done so far

| Game | Package record | Server origin + abort | Katika link + guard | App cancelled screen | App optimistic move | Bots swap | Live run |
| --- | --- | --- | --- | --- | --- | --- | --- |
| tictactoe | yes (published) | yes | yes | yes | yes | yes | yes |
| connect4 | yes (published) | yes | yes | yes | yes | yes | yes |
| checkers | yes (not published) | yes | yes | yes | after publish (multi-jump input) | done (needs publish to install) | yes |
| ludo | yes (private, not published) | yes | yes | yes | after publish | nothing to swap (bot has no rules) | yes (2 players) |
| chkobe | yes (not published) | yes | yes | yes | after publish | done (needs publish to install) | yes (1v1) |
| archery | yes (published 0.1.0) | yes | yes (1v1 only) | yes | new shot model written, not run on a phone | done and installed | yes (1v1) |
| chess | yes, thin helper around chess.js (not published) | yes (REST only) | yes | yes | n/a (the app uses chess.js) | nothing to swap | see notes |
| pool | yes (`@beta-gamer/pool` 0.1.0, built, not published) | yes | yes | yes | written (starts the shot at once from the package; needs publish to run) | done (needs publish to install) | see notes |
| fight-arena, football | not started | | | | | | |

## Step 0. Read-only review of the game and its package (always, before building)

1. Is there a package in `packages/<game>`? Run its tests (`npx tsx --test test/*.test.ts` inside it) and `tsc --noEmit -p .`.
2. Compare it with the tictactoe package on the CAPABILITIES, not only the paperwork: `initialState / legalMoves / applyMove / status`,
   `RULES_VERSION`, `buildMatchRecord`, vectors export, `STATUS.md`, `reference/` (verbatim original engine), no banned APIs
   (`Math.random`, `Date.now`, `structuredClone`, `.at(`, `Object.hasOwn`, `Math.sin/cos/pow/exp/atan2`). Connect4 was once wrongly called "more
   complete" because only the paperwork was compared: it had no `buildMatchRecord`.
3. Check the reference engine's sha256 against the claim and against git history (`git log --all -- <old engine path>`; `git show <commit>^:<path> | sha256sum`).
4. Write an **independent oracle** (see `examples/independent-oracle-checkers.ts.txt`): a move generator written from the README rules only,
   compared with the package at every ply of ~300 seeded random games, plus invariants (forced capture, piece counts, forged input refused).
5. Read the server handler (`src/lib/games/<game>/socket-handlers.ts`), katika's `src/services/testServer/<game>MatchTracker.js`, the app's
   `hooks/use<Game>Game.ts` and screen, and the bots repo engine for the game.
6. Report findings in plain language, including any rule difference that changes what a player or a stake sees (example: checkers' 80-ply draw, D7,
   which the owner confirmed on 27 Dec 2026).

## Step 1. Package: `buildMatchRecord`

- Replays the turns from the opening and returns `{ ok: true, record: { moves, snapshot, rulesVersion } }` or `{ ok: false, reason, at }`.
- Accept the shape the server STORES (checkers stores the old `{ from, to, captures? }`), so the record can be built from the handler's move history.
- Put it in `src/game.ts` (tictactoe, connect4) or `src/record.ts` when it would create an import cycle (checkers). Add the types and the exports.
- Tests (`test/match-record.test.ts`, copy checkers' or connect4's): empty game; won/drawn; input shapes; illegal turn gives `at`; input not
  mutated and record survives JSON; **300-400 random games** where the record equals the final state, replays to it, and (where possible)
  equals the ORIGINAL engine in `reference/`; a turn after the end gives `game_over`.
- **Mutation check** (break it 4-5 ways, see each fail, restore, and `cmp` against the backup): wrong `at`; snapshot not final; moves kept by
  reference; last turn skipped; old-shape moves not matched.
- Update the package `STATUS.md`.

## Step 2. Server handler

All edits are in `src/lib/games/<game>/socket-handlers.ts`:

1. Imports: `MatchStartInfo` from `@/lib/gaas/types`, `registerAbortHook` from `../shared/abort`, `buildMatchRecord` from the package.
2. `registerWebhookRecord(GAME, ...)`: send the record in `game.ended`. If the game already sends `moves`, **keep that field exactly as it is**
   (never rename or reshape a field) and ADD `snapshot` and `rulesVersion`. If the stored moves are not a legal game, fall back to the room's own
   board and `console.error`.
3. `startRoom(..., matchGroups?, matchInfo?)` passes `matchInfo` to `createGameRoom({ ..., matchInfo })`.
4. The matchmaker callback takes the 4th parameter `info` and passes it to `startRoom`.
5. `startMatch(..., { origin: 'hosted_rest' })` in the `hosted:start_match_request` subscriber; `startMatch(..., { origin: 'hosted_socket',
   initiatedBy: { playerId, sessionId } })` in the `hosted:start_match` socket handler (from `requireSession(socket)`).
6. `registerAbortHook(GAME, (roomId, { reason }) => { clearAfkTimer(roomId); gameStateManager.endGame(roomId, undefined);
   ns.to(roomId).emit('game:over', { winner: undefined, reason: 'cancelled', abortReason: reason });
   safeMarkSessionEnded(roomId, GAME, undefined, 'cancelled', { abortReason: reason, abortedBy: 'tenant' }); })`.
   **Stop whatever else the game owns** (see "Games with extra machinery" below).
7. The "USE AT YOUR OWN RISK" comment above `socket.on('hosted:submit_group', ...)`. Leave the `hosted:create` room-code flow alone.
8. `npx tsc --noEmit` must be clean.

Shared pieces already exist and need no per-game work: `POST /v1/rooms/:roomId/abort`, `src/lib/games/shared/abort.ts`, `MatchStartInfo`,
`GroupMatchmakerV2.busyReason` (refuses players already in a room, queue or group), the `match.started` fields `origin` / `initiatedBy`.

## Step 3. Server tests

- `test/<game>-abort.test.ts`: copy `test/connect4-abort.test.ts` with `sed` (game name, `initialize<Game>Handlers`, how the first mover is read from
  `game:started`, and the payload of a late `game:move`). 9 tests: origin for queue, REST and socket; abort tells players and refunds; 409 on a
  second abort; paused room; no key / unknown / other tenant; game without a hook answers 400; `hosted`-type sessions.
- `test/<game>-webhook-moves.test.ts` for the record (copy `connect4-webhook-moves.test.ts` or update the existing one).
- **Mutation check on the handler** (abort hook unregistered; tell-the-players emit removed; origin not passed to the room; REST label dropped;
  `initiatedBy` dropped; snapshot not sent; fallback board wrong). Always quote paths with spaces when backing up and restoring.

## Step 4. katika-server (`C:\Users\Ado Daniel NJ\Documents\GitHub\katika-server`)

- In `src/services/testServer/<game>MatchTracker.js`, right after `bg.createHostedTicket(...)` in stage 1, add the `linkBetToTicket` loop (copy the
  block from `tictactoeMatchTracker.js`). Order matters: the link must be written BEFORE the ticket can start.
- Add the game to `GUARDED_GAMES` in `src/services/foreignMatch.js`. Do it only once the abort hook exists AND the tracker writes the link.
- `tests/ticketLink.test.js`: add the game to the loop and to the tracker map. **Check each game really builds its own tracker** (an earlier
  version always built the tictactoe one and the mutation check caught it). `tests/foreignMatch.test.js`: add a guarded-game case.
- Everything else is generic: a `game.ended` with `reason: 'cancelled'` is refunded as a refund, and `matchSummary` keeps the match record
  (`moves`, `snapshot`, `rules_version`) for any game that sends one.
- Run every katika test file one at a time. `tests/accountDeletion.play.test.js` and `tests/testServer.routes.test.js` hang for ~100 s and report a
  file-level failure; they do exactly the same on the untouched commit, so skip them.

## Step 5. App (`C:\l\k`, branch `origin/v1_final`)

- `hooks/use<Game>Game.ts`: keep `abortReason` from `game:over`; export `isCancelled: gameResult?.reason === 'cancelled' && gameOver`.
- The result screen: `isDraw = !gameResult.winner && !isCancelled`; add the "Match Cancelled" title, the line "This match was stopped. You can
  start a new one.", and do not show the raw word `cancelled`. Never show `abortReason` to the player.
- Optimistic move (only after the package is published): copy `hooks/useTictactoeGame.ts` / `useConnect4Game.ts` (confirmed board + pending move,
  rollback on `error`, timeout, `game:started`, `game:reconnected`; stale-board guard; `rulesVersion` major check). Install with
  `pnpm add @beta-gamer/<game>@<version>`.
- **`pnpm add` / `pnpm install` wipes the Windows Gradle path patches** in `node_modules/.pnpm/...` every time it re-extracts a package. After
  installing, run `examples/repatch-gradle.js` (it patches only the copies that lack `buildStagingDirectory`), then check all copies. A
  `patch-package` entry would end this (adds a dependency: ask).
- `npx tsc --noEmit`: the project has 57 older errors; the count must not go up.

## Step 6. Bots repo (`betagamer-bots`): do it in the same session as the game, do not wait for the publish

The bots swap is part of every game and is never skipped or postponed. Write the code change in the same session and declare `"@beta-gamer/<game>": "^0.1.0"` in `package.json`. **Never create stand-in or shim folders in `node_modules` (or anywhere in the owner's repos) without telling the owner first; the owner objected on 27 Dec 2026.** Publishing takes the owner seconds, so ask them to publish the package, wait, then `npm install` and run the differential against the real package. If they want to go on before publishing, ask before creating any local link, and say exactly what it is and how to remove it. In the closing report always list the bots repo state (done / waiting on publish). First check whether the bot has any rules code at all (ludo's does not: the server sends the legal tokens, so there is nothing to swap) and whether a hand copy of a rule has drifted (chkobe's had).

- `npm install @beta-gamer/<game>@<version> --ignore-scripts`; swap the rules inside the engine class, keep its API and the bot's search code.
- Save the original engine file FIRST. Prove it with a differential (see `examples/bots-differential-connect4.ts.txt`): random boards x both
  players, `checkWinner`, valid moves, drops, and `getBestMove` at all difficulties, with the same seeded `Math.random` for both. Expect the only
  difference to be what the package refuses after a game is over. The hard bot is slow: use a few hundred to 1,500 boards.
- `npx tsc --noEmit` and the repo's own engine test must pass.

## Step 7. Live run against both servers (`examples/live-test.js`)

- The owner's servers (2500 Beta Gamer, 5500 katika) keep running the OLD code and Next allows only one dev server per folder, so run **a copy**:
  `robocopy` the repo (excluding `node_modules`, `.next`, `.git`, `test`, `docs`, and NOT `next.config.ts` on later refreshes) into the scratchpad as
  `bg-live`, junction `node_modules` back to the real one, and in the copy's `next.config.ts` set `turbopack: { root: 'C:/Users/Ado Daniel NJ' }`.
  Start it with `PORT=2501 WEBHOOK_URL=http://localhost:5501/api/webhooks/beta-gamer NODE_ENV=development npx tsx --env-file .env server.ts`.
- The script mounts ONLY katika's real webhook route on 5501 (never its sweep jobs: they could act on real stuck bets) and uses katika's own
  bet code with its `.env` service key. Run `GAME=<game> node live-test.js`.
- Test account: `user_id` 27 (danybeloved), wallet about 466,475 XAF, stake 100. It has 24 old `placed` bets (5 tic-tac-toe): never touch them.
  The script always refunds its own bets. Do not use or ask for the account password (signing in goes through Supabase Auth on the internet).
- Two scenarios: A, Katika's own match is left alone (then stopped by the script, which refunds); B, a foreign start over the hosted socket
  events is detected, aborted and refunded, with `origin: hosted_socket`, `initiatedBy` and the cancelled history label.
- Do not play a match to a winner: that settles real money. Stop only the server you started (TaskStop), and confirm the balance is unchanged.

## Step 8. Final checks and notes

- bhetagamer-api: `npx tsx --test --test-force-exit test/*.test.ts` (about 5 minutes; run it in one go) and `npx tsc --noEmit`; every package's own
  tests; katika per file; app `tsc` error count; bots `tsc` and engine test.
- Append a section for the game to `match-origin-and-abort.md` and tick the table above.
- Tell the owner what is left for them: publish, restart their servers, commit, phone check.

## Step 2b. Per-game AFK config (the owner's rule: every game independent, nothing shared)

Each game has its OWN `afk.ts` (or package config) that takes the timers and the automatic-move limit from the tenant's `gameRules` (`afk: { warnMs, timeoutMs }`, `maxAutoMoves`), falls back to the session's `afkConfig`, then to the game's old fixed numbers, bounds everything, and sends the effective values in `game:started`. Automatic moves are OFF by default; the AFK timeout then forfeits as before. Pull the move logic out of the socket handler into one function so the automatic move goes through the same path. Done for tictactoe, connect4, checkers, chkobe (28 Dec 2026), chess, archery and ludo. Copy `tictactoe/afk.ts` and `test/tictactoe-afk.test.ts` for a new game.

## Games with extra machinery (read before building the abort hook)

- **chess**: no package, only `chess.js`; its own reporter in `src/lib/games/chess/session.ts` and `match.started` fired from
  `chess/handlers/matchmaking.ts`; clocks; `game:resign` has no state check so `game.ended` can fire twice. The abort hook must stop the clock.
  Package idea in CLAUDE.md section 9: a thin `@beta-gamer/chess` helper (record would be PGN/FEN from chess.js).
- **chkobe**: done 27 Dec 2026. Hidden state (deck, hands) stays on the server and NEVER goes into the record: log only public actions (played card, draw count, deck size, check, leaver) and replay them with the package against the public table; prove it by playing the ORIGINAL engine and comparing public tables. Teams of 1 or 2: each team member's bet carries the team's ticket. Lesson: a mutation that does not fail may be a mutation that changes nothing (a "leak" via a field that is `undefined`); make the leak real before trusting the test.
- **archery**: the handler owns one timer per room (`status()` deadlines): the abort hook must clear it, and the room may be paused for a
  disconnect. Match state is `gameData.match`. Its record would be the ends and shots, not a board.
- **pool, fight-arena, football**: realtime simulation loops; the abort hook must stop the loop (`roomRemovedHooks` / `onRoomRemoved` exist in
  GameStateManager for real-time games). Their records are not board games: decide what the record means before building (ask the owner then).
- **ludo**: done 27 Dec 2026 with the owner's explicit go-ahead (it was another developer's; the owner picked it). Lesson: a timer that fires later (the winning move's delayed game over) can report a match twice after an abort: use a `reported` flag, NOT "room is finished" (resign finishes the room before it calls the game-over function).

## Things to resolve per game (found while playing, not fixed yet; check each game when you get to it)

- **An action sent while the room is paused is lost** (found in archery, 28 Dec 2026, and the owner believes it applies to all games). When a player's connection drops, the room is paused for up to 60 s. A move, ready or roll sent by the OTHER player in that window is refused with `Game not in progress` and is not queued: the player has to notice the notice and send it again (in archery the next step only started when the 10 s ready timeout fired). To decide with the owner per game: queue the action until the room resumes, or keep refusing but tell the player clearly in the app ("your opponent dropped, waiting for them") instead of a raw error. **Owner's decision (28 Dec 2026): for now, show a clear message, do not queue.** Archery's app does it: the hook listens to `player:disconnected` / `player:reconnected` (sent by the shared base handlers, so every game that uses `registerBaseHandlers` sends them), shows "Your opponent lost connection — waiting for them to come back…", and turns a raw `Game not in progress` into that sentence. Done for tictactoe, connect4 (both screens), checkers, ludo, chkobe and archery in the Katika app: the shared `hooks/useOpponentOffline.ts` plus `component/OpponentOfflineBanner.tsx` (one line in each game hook, one banner in each screen; archery has its own copy in its hook because it also rewrites the error text). A new game's app gets the same two lines. Not checked on a phone: the banner sits near the top; on the checkers screen it is drawn inside `GameLayout`, so its position there needs a look. Also check how each game's timers behave while paused (archery's wait and look again every 2 s; the others differ).

## Resigning and forfeiting (every game with three or more seats)

- A resignation is a forfeit. The match goes on while two or more GROUPS (a player alone, or a team) are still in it and ends when one group is left (`gameStateManager.groupsRemaining`, `handlePlayerQuit`, the shared `game:resign` in `socket-base.ts`). Never count players.
- A game that keeps its OWN list of seats (ludo, chkobe) passes a seat-left callback as the last argument of `registerBaseHandlers`; it takes the seat out of the game, announces it and re-arms the clock. The AFK forfeit uses the same function. A game with two seats needs nothing.
- Test it with a real match of three: the resigner gone from the game state, the others told, the next clock running, the resigner hearing nothing more (`test/ludo-resign.test.ts`, `test/resign-general.test.ts`).
- Katika keeps a player in an "active game" while their bet is `placed`: the bet is only settled when the whole match ends. Settling the resigner at once is a payout rule (`placesPaid`) and is the owner's to decide.

## What a game seats (every game: one entry, one reading)

- **Every game has ONE fixed table, written once: `GAME_TABLES` in `src/lib/games/shared/game-configs.ts`** (how many groups it plays, how many players a group may hold). It is fixed on the server, a tenant cannot change it, and it is NOT where a tenant's rules go (chkobe's card rules, ludo's rules and clocks stay in that game's own `gameRules`). Matchmaking only forms groups; what a group means is the game's own business, so the game says what it seats HERE and nowhere else.
- The table is held in three places, all reading that one entry: a tenant's `matchConfig` is brought back to it (`resolveMatchConfig`); the two hosted routes answer 422 `table_not_supported` for a table that is too BIG (too few groups is still the game server's 409); and the matchmaker's one gate, `handOff`, checks the whole table (too big AND too few) for every match, hosted or from the queue, before the game sees it, tells every player (`error`, code `TABLE_NOT_SUPPORTED`) and does not start. `onMatchFound` is called from `handOff` and nowhere else; a test reads the source and fails if a second call appears. So a game's socket handlers TRUST the table they are handed and do not check it again.
- A default (`GAME_MATCH_CONFIGS`) must lie inside its game's table; the server refuses to start if one does not. A game that plays one fixed shape (every two-sided game) does not write its default a second time: `defaultOf(game, waits)` reads it from the table. Do not keep a private copy of the numbers in a game folder (chess and chkobe each had one; both now read the platform entry).
- A new game adds its line to `GAME_TABLES` (copy the entry of the game nearest to it) and, if it seats exactly two sides of one, its name to `TWO_SIDES` / `SOCKET_GAMES` in `test/group-games.test.ts`; that test fails until every game has a table or is on its short list of games without one (today fight-arena, set aside on purpose, and subway-runner, one player). To let a game seat more later (team modes), change its one entry and its tests, and read what its handlers do with the bigger table first. Before this, asking tictactoe for three sides left the third player out without a word, checkers, chess and pool put two teammates against each other, connect4 seated four in a two-player game and archery started nothing while answering that it had.
- The end report of EVERY game is built by `resultGroups` (`shared/result-groups.ts`): one group per side, a team wins or loses as a whole, a place belongs to a side. Chess used to build its own copy; it now uses the shared one. Never write a second builder.
- Observed, not changed (owner's OK needed, it changes what a tenant receives): on a resignation the shared handler takes the resigner's seat out of the room before the match is reported, so tictactoe, connect4, checkers and archery list only the WINNER's side in `game.ended`; chess and pool keep both sides. Pinned in `test/group-games.test.ts` (`REPORT_DROPS_THE_RESIGNER`).

## Every socket handler is guarded (and what that does not do)

- `src/lib/socket/guard.ts`, installed once in `server.ts` right after Socket.IO is created and BEFORE any game registers its namespace, wraps every `socket.on` / `socket.once` of every game (ludo's and fight-arena's too, with no edit to them). A handler that throws or rejects is contained: logged (30 lines a minute at most), the sender gets `error { code: 'BAD_REQUEST' }`, every other player carries on. `server.ts` still shuts down on a truly unhandled error; that policy is deliberate and stays.
- Why: a live run on 1 Jan 2027 found that ONE logged-in player emitting `matchmaking:join` with a null payload reached `data.playerId`, the rejection was unhandled, and the whole game server exited for every match. The same run found 83 handlers across 8 games that throw on junk (null, numbers, strings, arrays): the guard contains them, but a NEW handler should still refuse a payload it cannot use, and must not rely on the guard. `test/socket-guard.test.ts` sends junk at every event of eight games and fails if anything escapes or if `server.ts` stops installing the guard first.
- Never look a game up with `REGISTRY[name]` on a plain object: `constructor` and `__proto__` are names every object inherits, so `game=constructor` used to be treated as a game (a 503 after a wait, not a 400). Use `own()` in `game-configs.ts` (`getMatchConfig`, `getGameTable`, `getAfkConfig` do).
- A signature compared with `crypto.timingSafeEqual` must have its length checked first: it THROWS on different lengths (Katika's webhook answered a forged short signature with a 500 and a stack trace; fixed in katika-server).

## Live runs on the real databases

- The unit tests fake Supabase. `docs/notes/examples/live-run.js` runs every game against the real databases (the game server's and Katika's) through a second server, plays matches to a resignation (no stake, no winner), probes REST and sockets with hostile input, forges Katika webhook signatures, then proves what landed in the database and removes exactly those rows by session id. `anon-key-probe.js` counts what the public anon key can see. The header of `live-run.js` says how to start the second server: Next 16 locks `.next`, so it runs from a COPY of the repo in a temp folder (remove its `node_modules` junction with `cmd /c rmdir` before deleting the copy).
- Run it after any change to matchmaking, sockets or the database code, and before telling the owner a game is done.

## Pitfalls already hit

- Quote every path with spaces in scripts; an unquoted backup path once left six deliberate breaks in the source (reverted by hand and checked).
- A mutation check that "passes" the tests means the test does not exercise that code: fix the test, not the check.
- `dispatchWebhook` sends nothing for sessions whose mode is not `live`.
- The webhook's top-level `sessionId` / `players` describe only the first participant's session; read `groups[]` and `sessionIds` for everyone.
- `meta_data.groupId` on a katika bet is the PLAYER id; the ticket id is `meta_data.ticketId`.
- Match ids: `match.started.matchId` is the room id the abort route needs.
- `GameStateManager.deleteRoom` removes a player's room mapping even when they are already in a newer room (known bug, unfixed); the busy check
  scans rooms instead of that map.
- **Never leave a `.ts` file under `docs/`, `reference/` or any folder the root tsconfig includes unless it compiles: `next build` and `npx tsc --noEmit`
  type-check EVERY `.ts`/`.tsx` in the repo.** Example scripts there carry a `.txt` suffix (copy one out and rename it to run it), like
  `packages/ludo/reference/*.txt`.
