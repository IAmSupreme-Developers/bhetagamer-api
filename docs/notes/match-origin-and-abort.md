# Match origin on `match.started`, and aborting a running match

Done for **tictactoe** on 27 Dec 2026. The other games get the same treatment later; this file is what was found and
decided, so each game can be moved the same way.

## Why

A tenant (Katika) can only know about matches it created through its own REST calls. A player can also start a match
without it: the `hosted:submit_group` / `hosted:start_match` socket events let any connected player name other free
players into a match. The tenant needs to (1) see that such a match exists and who was involved, and (2) stop it with a
reason. Kept on purpose: the socket events stay (documented as risky); the tenant reacts instead.

## What was verified by running it (tictactoe)

- `match.started` fires for the public queue, the REST ticket path and the socket pool path.
- The group ids in `match.started.groups[]` are the ids the tenant was given: for REST tickets, the group id **is** the ticket id.
- `dispatchWebhook` fills the standard envelope (`sessionId`, `game`, `mode`, `matchType`, `players`) from ONE session
  record, the one passed as `sessionId`. In a hosted match every player has their own session with one player, so
  `data.players` lists only that one player. **Read `groups[]` for the full roster, not `players`.**
- `dispatchWebhook` sends nothing when the session's `mode` is not `live`.
- Ending a running room from outside (`endGame` + `safeMarkSessionEnded(..., 'cancelled')`) gives `game.ended` with
  `result.reason: 'cancelled'`, frees the players, and makes later moves fail with "Game is not in progress". It tells the
  players **nothing** on its own, so the abort hook must emit `game:over` itself.
- `hosted` session type (`matchType: 'hosted'`, what Katika creates) behaves the same as `private` in all of this.
- A paused room (a player dropped) can be aborted.

## What was built

1. `match.started` now also carries (additive):
   - `origin`: `queue` | `hosted_rest` | `hosted_socket` | `hosted` (a game that does not say which hosted path).
   - `initiatedBy: { playerId, sessionId }`: only for `hosted_socket`, the player whose socket sent `hosted:start_match`.
     Absent for REST (the API key already says who) and for the queue.
   Plumbing: `MatchStartInfo` (`gaas/types.ts`) -> `startMatch(..., info)` / `finishMatch` in `GroupMatchmakerV2` ->
   `onMatchFound(game, groups, config, info)` -> `createGameRoom({ matchInfo })` -> webhook.
2. `POST /v1/rooms/:roomId/abort` (API key), body `{ reason?: string }` (trimmed, at most 200 characters, default `unspecified`).
   - 404: unknown room, another tenant's room, or a room with no session (same answer, so ids cannot be probed).
   - 409: the room is not `playing`/`paused`. 400: the game has not registered an abort hook.
   - 200: `{ status: 'aborted', roomId, game, reason }`.
3. A game opts in with `registerAbortHook(GAME, (roomId, { reason }) => ...)` from `games/shared/abort.ts`, in its own
   socket handler. Tictactoe's hook: clear the AFK timer, `endGame`, emit `game:over { reason: 'cancelled', abortReason }`
   to the room, `safeMarkSessionEnded(..., 'cancelled', { abortReason, abortedBy: 'tenant' })`.
4. What the tenant receives: `game.ended` with `result.reason: 'cancelled'` and `result.finalState: { abortReason, abortedBy: 'tenant' }`.
   (`match.cancelled` was not reused: it means "a pending session never started" and its route refuses active sessions.)

Tests: `test/room-abort.test.ts` (9 tests, mutation-checked: dropping `origin`, dropping the tell-the-players emit,
dropping the tenant check and dropping `initiatedBy` each fail the tests).

## To do per other game (not done)

- Pass `info` from the game's `onMatchFound` into `createGameRoom({ matchInfo })`, and pass `{ origin: 'hosted_rest' }` /
  `{ origin: 'hosted_socket', initiatedBy }` from its two hosted paths. Until then those games send no `origin`.
- Register an abort hook. Check what the game owns that must be stopped: archery has one timer per room, pool and
  fight-arena run realtime loops, chess has a clock, ludo/chkobe have more than two players. Do not copy the tictactoe
  hook blindly. **Ludo is owned by another developer: do not touch it.**
- Add the game to the abort route's expectations (the route is generic; a game with no hook answers 400).
- Clients: `game:over` now can carry `reason: 'cancelled'` and `abortReason`. A client that shows text per reason needs a
  line for it. The katika app hook (`hooks/useTictactoeGame.ts`) stores `reason` as is.

## Not verified / known

- Katika's side (treating an unknown `groupId` as foreign, calling abort, settling a `cancelled` result) does not exist yet.
- A webhook is fire-and-forget on this side. A tenant should also re-check at match end.
- The abort hook is registered when the game's handlers are initialised; a route running where they are not (a separate
  process) would answer 400. The registry sits on `globalThis` for the single-process custom server.

## Katika-server side (tictactoe, done 27 Dec 2026)

- `src/services/beta-gamer.js`: `abortMatch(roomId, reason)` calls `POST /v1/rooms/:roomId/abort`. `roomId` is the `matchId` of `match.started`.
- `game.ended` with `result.reason === 'cancelled'` is a REFUND (`cancelBet`), recorded on the bet as a cancelled match with the abort
  reason as its label. Before this it was settled as a draw (same money, wrong history).
- The tictactoe tracker writes `meta_data.ticketId` on each staked bet when it makes the ticket (`bet-service` `linkBetToTicket`).
  `meta_data.groupId` is NOT the ticket: that older field holds the player id.
- `match.started` is now handled (`src/services/foreignMatch.js`). For each staked bet it compares `meta_data.ticketId` with the group
  that player is in: same = ours; different = foreign (recorded in `meta_data.foreign_start`, then `abortMatch(matchId, 'unrecognized_start')`,
  not awaited); no `ticketId` = unknown, logged and NOT aborted. Free play and bot-only groups are ignored.
- Guarded games: `GUARDED_GAMES` in `foreignMatch.js` (tictactoe only). Add a game there when its abort hook exists AND its tracker writes the ticket link.
- Tests: `webhooks.test.js` (5 added), `foreignMatch.test.js` (13), `tictactoeTicketLink.test.js` (2). Seven separate mutations each fail tests.
- Not changed: the history outcome label for a refund still reads "Refunded — match did not start" (`matchSummary.OUTCOME_LABELS`), the
  reason line says what happened. Katika's `tests/accountDeletion.play.test.js` and `tests/testServer.routes.test.js` hang for about 100 s
  and report 1 failure (the file, not a test); they do the same on the untouched commit.

## Connect4 (done 27 Dec 2026)

- Package: `buildMatchRecord(moves, config?)` added to `@beta-gamer/connect4` (published 0.1.0): the columns played plus the final state, replay-checked against the original engine on 400 random games. The `game.ended` webhook now carries `moves` (columns), `snapshot` and `rulesVersion` (`test/connect4-webhook-moves.test.ts`).
- Server handler: `origin` / `initiatedBy` passed through, abort hook registered, risk comment on the hosted socket events. `test/connect4-abort.test.ts` (9 tests, five mutations each fail).
- katika-server: connect4 tracker writes `meta_data.ticketId`; `connect4` added to `GUARDED_GAMES`; `tests/ticketLink.test.js` now covers both trackers (an earlier version always built the tic-tac-toe tracker, found by a mutation check).
- App (`C:\l\k`): optimistic move, rollback and stale-board guard in `useConnect4Game.ts`, "Match Cancelled" screen in `Connect4/gameplay.tsx`. Not yet seen on a phone. Installing the package re-extracted three Gradle modules and wiped the Windows path patches again; re-applied.
- Bots repo: `Connect4Engine` rules now come from the package. 1,500 random boards x both players against the saved original: no differences in winner, open columns, open drops or the bot's move at all three difficulties (2,052 bot moves). Only difference: a drop after a win is refused.
- Live run (my own copies on 2501/5501, real Supabase, test account, 100 XAF): own match left alone, foreign start detected, aborted, refunded; wallet back to start.

## Checkers (done 27 Dec 2026)

- Package: reviewed first. Reference engine hash matches git history; an independent move generator written from the README rules agreed on 20,513 positions. `buildMatchRecord` added (`src/record.ts`, replays old-shape or new-shape moves, 7 tests, five mutations each fail). The 80-ply no-progress draw (D7) was confirmed by the owner and kept.
- Server: `moves` in the `game.ended` webhook is unchanged (`{ move, playerId, ... }` entries); `snapshot` and `rulesVersion` added. Origin/initiatedBy, abort hook and risk comment as in tictactoe and connect4 (`test/checkers-abort.test.ts`, seven mutations each fail).
- katika-server: checkers tracker writes `meta_data.ticketId`; `checkers` guarded; `tests/ticketLink.test.js` covers all three trackers.
- App: `isCancelled` in `useCheckersGame.ts`, "Match Cancelled" in `Checkers/main.tsx`. No optimistic move yet (multi-jump input is a bigger change; wait for the published package).
- Not done: `npm install` in `packages/checkers`, publish, bots engine swap (after publish), phone check.
- Live run (my own copies on 2501/5501): own match left alone, foreign start stopped and refunded, wallet back to start.

## katika-server now keeps the match record (27 Dec 2026)

For games whose `game.ended` carries a record (tictactoe, connect4, checkers), `matchSummary.buildEndedSummary` saves `moves`, `snapshot` and
`rules_version` on every player's bet in `meta_data.match`, each part only when it stays under 20,000 characters (otherwise `null`, like
`pgn`). `move_count` is taken from the record when the result has none. A game that sends no record adds none of these keys. Stopped (cancelled)
matches keep their cancelled summary and carry no record. The app is unchanged: its match detail screen still shows no board (it could draw the
final board from `snapshot`). Not checked against a live played-out game: the live runs only ended matches by abort, to avoid moving real money.

## Ludo (done 27 Dec 2026)

- Package: reviewed first (reference engine matches git history; the two failing hermes tests were a `%20` path bug in the test, fixed). `buildMatchRecord(setup, moves)` added: replays rolls, moves and removals (dice are the values the server rolled), 8 tests incl. 240 random games, seven mutations each fail. Package private and unpublished; owner decisions O1 to O5 still unanswered.
- Server: room keeps `setup` + `actions` in `gameData`; `game.ended` carries `moves`, `setup`, `snapshot`, `rulesVersion`; origin/abort like the others. New `gameData.reported` flag: the winning move ends the game from a timer, so an abort in that window could report a match twice (the first version of the guard, "skip if the room is finished", broke every resignation because the shared resign handler finishes the room BEFORE calling `emitGameOver`; the tests caught it). `test/ludo-abort.test.ts`: 13 tests, nine mutations each fail.
- katika-server: ludo tracker writes the ticket link; `ludo` guarded (judged group by group, so 3 and 4 seat matches work); `matchSummary` also keeps `setup`. App: `isCancelled` in `useLudoGame.ts`, "Match Cancelled" in `(games)/ludo/main.tsx`.
- Not done: publish (package is `private`), bots engine swap and the app's optimistic move (after publish), phone check, 3 and 4 player live run (the live run used 2).
- Live run (my own copies on 2501/5501): own match left alone, foreign start stopped and refunded, wallet back to start.
- Fixed on the way: the example scripts under `docs/notes/examples` were `.ts` files, which `next build` and the root `tsc` type-check; they now end in `.txt`.

## Chkobe (done 27 Dec 2026)

- Package: reviewed first (362 tests, no banned APIs, reference engine documented). `buildMatchRecord(setup, moves)` added: replays only PUBLIC actions (a play with the full card and declared suit, a draw or penalty with its count, whether the discard pile was reshuffled and the deck size after, a check call, a leaver) from the public table as dealt, with the teams and rules. A record never holds a hand or the deck. `weighted_score` cannot be recorded (settling it needs every hand): such rooms fall back to the public table. 12 tests; every game of six rule sets is played on the ORIGINAL engine and the record must end on its public table; eight mutations each fail.
- Server: the room keeps `setup` + `actions` (`record.ts`); `play-step.ts` logs penalty, play and check, the draw handler logs draws, the AFK forfeit logs the leaver; `game.ended` carries `moves`, `setup`, `snapshot: { table, groups }`, `rulesVersion`. Origin/initiatedBy, abort hook, risk comment as in the other games. No timer can report a chkobe match twice, so no `reported` flag was needed. Tests: `chkobe-abort.test.ts` (11, incl. a real played sequence over sockets and "no card still in a hand appears in the record"), `chkobe-play-step.test.ts` (+5 deterministic ones for penalty, check and the fallback); nine plus four mutations each fail (a mutation that only looked like a leak did not, a real one did: the first attempt was ineffective, checked).
- katika-server: chkobe tracker writes the ticket link per team member (teams of 1 or 2); `chkobe` guarded and tested with a 2v2 where teammates share a team ticket. App: `isCancelled` in `useChkobeGame.ts`, "Match Cancelled" in `(games)/chkobe/main.tsx`.
- Not done: publish (package has no licence, not on npm), bots engine swap and the app's optimistic play (after publish), phone check, a 2v2 live run (the live run used 1v1).
- Live run (my own copies on 2501/5501): own match left alone, foreign start stopped and refunded, wallet back to start.

## Bots repo (betagamer-bots), 27 Dec 2026

- Done: tictactoe and connect4 (earlier), and now **chkobe** and **checkers**; **ludo needs nothing**: its bot has no rules engine (the server sends `movableTokens`), it only picks among them. Chess, archery, pool, football have no package yet.
- chkobe: `src/bots/chkobe/legality.ts` was a hand copy of the server's `canPlay` and had DRIFTED (the server's jokers follow their colour, the copy did not know it, so the bot could not see jokers it was allowed to play). Its `canPlay` now calls `@beta-gamer/chkobe`. Compared over every card x every top card x 10 states x 5 rule sets (29,160 cases each): identical for the old wild-joker rules, rank-only matching and the stacking rules; under the shipped rules 260 cases differ, ALL of them a joker the old copy refused and the server accepts. Bots' own tests: legality 11/11, difficulty 7/7.
- checkers: `CheckersEngine` (rules) now runs on `@beta-gamer/checkers`; the search (`CheckersBotEngine`) is unchanged except `getAllMoves` takes the side's moves in one pass. Compared on 60 random games with the saved original (4,177 positions): per-piece move lists 263,488, identical including ORDER; game-over verdicts identical; 21,197 moves applied with identical boards; the bot's pick identical at easy and medium (321 positions each). The hard bot was not compared pick by pick (depth 9 takes ~30 s per position) but its timing test picks the same move on the same position, and the new engine is faster: 29.4 s against 34.9 s. Known package differences (draw after 80 plies instead of the never-firing 200-move check; a made-up capture list is matched, not trusted) did not show up in these positions. Bots' own test: checkers-engine 5/5.
- Install state: `package.json` declares `@beta-gamer/checkers` and `@beta-gamer/chkobe` (`^0.1.0`). A stand-in folder I had made in `node_modules` to test them was removed on 27 Dec 2026 at the owner's request (never make one without asking); the owner then published chkobe and ran `npm install`. Checkers still waits for its publish.
- Example scripts: `docs/notes/examples/bots-legality-differential-chkobe.ts.txt`, `bots-differential-checkers.ts.txt`.

## Archery (28 Dec 2026)

- Found at review: the package and the server were already on the NEW shot model, but the Katika app, the bots repo and katika's tracker still spoke the OLD one (`archery:shoot {aimNorm, power}`, `archery:shot`, `rules.minPower`, lobbies of 2 to 4), which the server had removed. Archery could not be played from the app or by a bot. The owner chose "move to the new model" and "archery becomes 1v1 in katika".
- Package: `buildMatchRecord(setup, moves)` added (`src/record.ts`): actions `ready`, `shot` (with the server's `nowMs` and the shot's `secretSeed`), `timeout` and `leave`; the snapshot drops the flight paths so it fits katika's 20,000-character limit per part. 10 tests incl. 240 random matches with timeouts, forfeits and shoot-outs; eight mutations each fail. Archery is a redesign, so there is no original engine to compare with (CLAUDE.md section 4a).
- Server: the room keeps `setup` + `actions`; `game.ended` carries `moves`, `setup`, `snapshot`, `rulesVersion`; a resignation or AFK removal is applied to the match as a `leave`. `rulesVersion` is now in `game:started`, `archery:update` and the reconnect payload (closes the OPEN item in CLAUDE.md section 4a). Origin/initiatedBy, abort hook (clears the room timer) and the risk comment as in the other games. `test/archery-abort.test.ts`: 15 tests over real sockets; nine mutations each fail (the "abort does not clear the timer" mutation is not tested because the timer callback also refuses a finished room, so the clear is belt and braces).
- katika-server: archery is 1v1 (`archeryMatchTracker.js` ignores any other `maxGroups`; `matchmaker/config.js` 2 to 2), the tracker writes the ticket link, `archery` is guarded. Tests: ticket link, a 1v1-only test (four players make two matches), a foreign archery start; three mutations each fail.
- App (`C:\l\k`): `hooks/useArcheryGame.ts` rewritten on the package (inputs only, `archery:update`, reconnect view, stale-update guard, `isCancelled`, newer-major-version notice); `component/ArcheryScene3D.tsx` rewritten (target at the end's distance/offset/height from the scene, drag to aim in degrees, pick a bow and an arrow, hold to draw, release to shoot, public hand sway wobble, still-air sight mark, the server's flight path animated on both phones); `(games)/archery/main.tsx` (ready button with countdown, end/shoot-out label, "Match Cancelled"), `bet.tsx` (no player count), `ArcheryMatchmaking.tsx`; replay recorder understands `archery:update`. Checked: `tsc` against the package source through a temporary config (no archery or replay errors), replay tests 44/44. NOT run on a phone or in expo-gl: the 3D scene is untested visually; the controls need a play-through.
- Bots: `ArcheryEngine.ts` and `ArcheryBot.ts` rewritten on the package (`suggestedAim`, `swayAt`; easy/medium/hard differ in wind and sway compensation, aim error, draw and equipment choice). `test/archery-engine.ts` 10/10: every shot accepted by the server rule; on 400 scenes each, average points 4.4 / 7.6 / 9.2 (easy / medium / hard).
- Published 0.1.0 by the owner on 28 Dec 2026, then installed: `npm install` in the bots repo (tsc clean, archery engine test 10/10 with identical numbers, all other bot tests pass), `pnpm add @beta-gamer/archery@0.1.0` in the app (pnpm also added it to `minimumReleaseAgeExclude`, like the other two packages), Gradle path patches re-applied and checked on all 8 copies, app `tsc` back to its 57 older errors with none in archery or replay, replay tests 44/44.
- Needs the owner: look at the screen on a phone (the 3D scene and controls were never run visually), tell tenants the `gameRules` keys changed (CLAUDE.md section 4a), commit, restart the servers on 2500/5500.

## Chess (28 Dec 2026)

- What chess is: the rules are `chess.js` (shared by the server and the app already), so the package `@beta-gamer/chess` is a thin helper, not a rules engine: per-match config, move playing with the board's result in the server's words, clock arithmetic, and the match record. It exists because the owner asked for per-game config at initialisation (clock, increment, AFK warning and timeout, automatic moves before a forfeit), like ludo's `afk.ts`, and for the record/abort/origin pieces the other games have. `chess.js` is a peer dependency.
- Found at review: (1) the `pgn` the server sends in `game.ended` is only the LAST move with a FEN header, because it rebuilt the game from the FEN on every move; (2) for the same reason threefold repetition could never end a game; (3) chess.js accepts a "null move" (`--`, or `null`) and the original handler passed it through, so a player could pass their turn at will; (4) `game:resign` had no room-state check, so a resignation after the end reported `game.ended` again. (1) was fixed with the owner's OK (28 Dec 2026): the `pgn` field now holds the whole game, in `game:over` and `game.ended`. (2) was changed on 28 Dec 2026 with the owner's OK: threefold repetition is now a draw by default (package 0.2.0, `repetition: false` in a match's rules turns it off); the server passes the moves played so far to the package, because a FEN alone cannot show a repeat. (3) and (4) are closed; the owner approved the security fix (3).
- Package: `resolveChessConfig`, `tryMove`, `afterMove`, `buildMatchRecord`, `legalMoves`, `autoMove`, `flipSquare`; 47 tests incl. perft of five known positions and a line-by-line differential against the original handler (7,131 plies); 16 mutation breaks, each fails a test (one needed an extra test first). Details in `packages/chess/STATUS.md`.
- Server (`src/lib/games/chess`): new `config.ts` (first connected player's session `gameRules` + `afkConfig`), `play.ts` (the whole of what `game:move` did, shared with the AFK timer's automatic move), `record.ts`; timers read the match's config; `game:started` now also carries `rulesVersion` and the effective `config` (and `afkTimeoutSeconds` follows it); `game.ended` carries `moves`, `setup`, `snapshot`, `rulesVersion`; origin/initiatedBy on `match.started`; abort hook clears the clock and AFK timers. Tenant `gameRules`: `initialMs`, `incrementMs`, `maxAutoMoves`, `repetition`, `afk: { warnMs, timeoutMs }`; defaults are the old numbers (10 minutes, warning 60 s, forfeit 90 s, no increment, no automatic move) except `repetition`, which is on. `test/chess-abort.test.ts`: 19 tests over real sockets; the mutation list is in the final report below.
- Automatic moves: with `maxAutoMoves` N > 0 the AFK timeout plays a legal move for the player instead of forfeiting them, up to N in a row (their own move resets the count); the N+1th AFK timeout forfeits. The move is a plain deterministic one (`autoMove`), recorded with `auto: true`. Off by default.
- katika-server: chess tracker writes the ticket link; `chess` guarded; the test that used chess as "a game that cannot be stopped" now uses pool. App: `isCancelled` and the "Match Cancelled" screen, the AFK banner text follows `maxAutoMoves`, and the opponent-offline banner. Bots: nothing to swap (the bot uses Stockfish and chess.js, no hand copy of the rules).
- Live run (my own copies on 2501/5501, 28 Dec 2026): scenario A (katika's own match left alone, then stopped and refunded) passed. Scenario B (a foreign start over the hosted socket events) cannot happen for chess: it has no `hosted:submit_group` / `hosted:start_match` socket events, only the REST bridge, so there was nothing to detect (the staked player never got a match; my script's safety net refunded the bet; the wallet is back at 466,475). Full server suite 610 tests: 609 passed; the one failure was `chkobe-abort` "record: game.ended carries the public actions", which passes alone (twice) and is unrelated to chess (a timing-sensitive test over real sockets).
- Not done: publish (new package, no licence field, `pnpm build` never run here: tsup is not installed in `packages/chess`; run `npm install` inside it first), the live run, a phone check, hosted socket events for chess (it has only the REST ones, so there is no `hosted_socket` origin for chess).

## Per-game AFK config and automatic moves: tictactoe, connect4, checkers, chkobe (28 Dec 2026)

- Why: the owner wants every game independent (no shared timers, nothing that stops a game from evolving), like ludo's `afk.ts`, archery and chess. Before this, those four had fixed numbers (tictactoe 60 s, connect4 90 s, checkers 90 s, chkobe 120 s, with the warning 20, 30, 30 and 30 s before the end) and no automatic moves.
- What each game has now: its OWN `src/lib/games/<game>/afk.ts` (no shared file; copies on purpose). The tenant sends `gameRules: { afk: { timeoutMs, warnMs }, maxAutoMoves }` with POST /v1/sessions; the numbers are bounded (5 s to 300 s; 0 to 10 automatic moves; the warning always fits before the timeout) and the EFFECTIVE values go to the clients in `game:started` (`afkTimeoutSeconds`, `afkWarnSeconds`, `maxAutoMoves`; checkers and chkobe did not send the warning seconds before). Precedence per value: `gameRules.afk`, then the session's shared `afkConfig` (so a tenant that already sets it keeps working), then the game's old fixed number. "First connected player's session that carries a value wins", the rule the other games use. With nothing set, nothing changes.
- Automatic moves (`maxAutoMoves` N > 0, off by default): at the AFK timeout the server plays a plain move for the player instead of forfeiting them, up to N in a row for that player (their own move resets the count); the next AFK timeout after that forfeits as before. The move goes through exactly the same code as a player's own move (a `makeMove` / `doPlay` / `doDraw` function pulled out of the socket handler), so every check and every event is the same; `game:move:made` (tictactoe, connect4, checkers) and `chkobe:move` / `chkobe:drew` carry an extra `auto: true`. The picks are deterministic and unhelpful on purpose: tictactoe an empty cell and connect4 a column that is not full (both chosen from the move count), checkers one of the legal moves in a fixed order (so a forced capture stays forced), chkobe the first card the engine accepts in id order (declaring the suit held most when a joker asks for one), else a draw.
- Found while doing it: tictactoe and connect4 read `afkTimeoutSeconds` / `afkWarnSeconds` from the join message but the queue path never used them (the fixed number always won); only connect4's `private:join` passed the client's own value to the room. Now the tenant's rules win over any of those.
- Tests: `test/{tictactoe,connect4,checkers,chkobe}-afk.test.ts` (9 each): defaults equal the old numbers in `game:started`; tenant rules and bounds; the AFK forfeit with no automatic moves; the automatic moves up to the limit and then the forfeit (over real sockets); the count reset by a player's own move (tictactoe, connect4, checkers; chkobe's hands are random so its test checks the invariants instead); the config on its own (defaults, precedence, bounds, junk); the picker (legal, deterministic, frozen values). Mutation checks: see the final report.
- Not done: the apps show nothing new for these four (only ludo, pool and chess render an AFK banner today, and the screens already show moves that arrive without the player's own action); chkobe's two-player AFK ending does not log a `remove` action in the match record (it never did).

## Pool (28 Dec 2026)

- What changed in the design: pool had no package, the server held its own copy of the physics (`HeadlessPool.ts` on top of the web client's `src/app/games/pool/lib`), the Katika app held a copy of the board geometry and the bots repo a third copy of the whole physics. The README said the client simulates shots; the server in fact simulated every shot. There is now ONE package, `@beta-gamer/pool` 0.1.0 (built, not published): a deterministic shot simulation (own `sin`, `cos`, `atan2`: no engine-dependent maths), the 8-ball rules exactly as they were, a per-match config, `autoShot`, and `buildMatchRecord` / `verifyMatchRecord`. The server runs it for every shot; the app can run the same package to start its own shot at once (the owner's wish: the shot must not wait for the round trip); the bots search with it.
- Balls now have a fixed id and one order (index 0-6 yellow `y1..y7`, 7-13 red `r1..r7`, 14 black `b`, 15 cue ball `w`). The web client keeps its balls in a different array order from the server; shots from the same table differed in 12% of random cases between the two orders (measured on the real code). Everything now finds balls by `index`.
- Proof: the differential test plays 1,603 random shots (120 games x 14, from the original server simulation kept in `packages/pool/reference/`) on the original and on the package from the same position: same balls potted, fouls, turns, groups, scores and winner every time, positions within 0.0008 px and the recorded trajectories frame for frame. 84 vectors recorded from the original are frozen in `vectors/pool.json`. One deliberate difference: the cue ball's `visible` flag is `!inHole` always (the original left it false after a pot when no spot was placed). Rule gaps (cushion rule, called pocket, 8-ball on the break) are NOT implemented and not added (D9: keep today's behaviour); the README no longer claims them.
- Config at init (tenant `gameRules`): `afk: { timeoutMs, warnMs }` and `maxAutoShots`. Defaults are the old numbers (90 s, warning at 60 s, forfeit at the first timeout, no automatic shot). With `maxAutoShots` N > 0 the AFK timeout plays a plain shot for the player instead of forfeiting them, up to N in a row (a real shot resets the count): a firm tap (power 25) straight at the nearest ball they may hit first, ball in hand placed on the first free spot of a fixed scan. `pool:shot:resolved` carries `auto: true` for it and the record marks it. `game:started` now also carries `rulesVersion`, `config` and `afkTimeoutSeconds`; `pool:shot:resolved` also carries `shot` (the shot as played, power cut to the maximum) and `rulesVersion`; the reconnect payload carries `rulesVersion`.
- Server (`src/lib/games/pool`): `play.ts` (the whole of what `pool:shot` does, shared with the AFK timer's automatic shot), `record.ts`, `config.ts`; origin/initiatedBy on `match.started` (`hosted_rest` for the REST path; pool has no hosted socket events); abort hook clears the timers; `game.ended` carries `moves` (the shot inputs, plus `afk` / `resign`), `setup`, `snapshot` (final board, a summary of every shot, the result) and `rulesVersion`; `game:resign` now refuses a finished game (it reported twice). Fixed on the way: an invalid ball-in-hand spot used to clear the player's timers before refusing the shot, leaving them with no countdown. A disconnect forfeit is reported by `GameStateManager` before the game can log it, so that record ends without a result (the `result` of `game.ended` still has the winner and reason).
- Tests: `packages/pool` 39 (differential, vectors, rules by hand, config, auto-shot, record, hygiene that bans engine-dependent maths); `test/pool-play.test.ts` 10 (the room-data glue, array order, counters); `test/pool-server.test.ts` 16 over real sockets (origin, abort, config, shots, automatic shots to a forfeit, the count reset, record, resign, reconnect). Full server suite 675/675 (was 646 before pool). Mutations: 21 in the package and 20 in the server (the list is in `packages/pool/STATUS.md` and the final report); every one was caught, three only after a test was added.
- katika-server: the pool tracker writes the ticket link on each bet; `pool` is guarded (a foreign start is stopped and refunded); `tests/ticketLink.test.js` and `tests/foreignMatch.test.js` cover it (the old "game that cannot be stopped yet" test now uses football). App: `component/pool/predict.ts` plays the player's own shot with the package at once and `usePoolGame` reconciles with the server's answer at the end of the shot (the server's table wins; a refused shot is taken back), the "Match Cancelled" screen, a notice when the server played a shot for a player, the replay line for an automatic shot. Bots: `PoolEngine.ts` rewritten on the package (the 350-line physics copy is gone), `test/pool-engine.ts` 5 checks (hard fouls 0 times in 25 tables against 16 for blind shots).
- Needs the owner: `npm install` inside `packages/pool`, then publish `@beta-gamer/pool` 0.1.0 (the app and the bots already declare it; nothing in them runs until it is installed); then install it in the app and the bots, run the app on a phone (the prediction code was only type-checked and its logic run against the package source), restart the servers on 2500/5500, commit. Decisions still open: whether the automatic shot should be smarter, rules from the old README (D9), one frame vs a race to N frames.
- Live run (my own copy on 2501, 28 Dec 2026): scenario A (katika's own match left alone, then stopped through the abort route and refunded; user 27, stake 100 XAF, wallet back to 466,475) passed. Scenario B (a foreign start over hosted socket events) cannot happen for pool: it has only the REST bridge, like chess. A whole no-stake match between two bots over real sockets (test-mode sessions, 90 shots) ended in a legal black-ball win, 7-4, with wrong-colour pots and fouls on the way; every `pool:shot:resolved` carried the trajectory, `rulesVersion` and the outcome. Full server suite 675/675; app tests 101/101; katika `ticketLink` 17/17 and `foreignMatch` 21/21.
- Seen, not changed (it was always so): the bot's shot score only rewards potting once it has a group, so on an open table both bots shoot to spread the balls and nobody pots for the first dozen shots; a match between two bots takes about 2.5 minutes. The owner may want the bot to try to pot on an open table.

## Resigning from a match that goes on: `player.resigned` (31 Dec 2026)

A resignation is a forfeit. A match goes on while two or more groups (sides) are still in it and ends when one group is left, so with two players resigning ends the match at once (`game.ended`, reason `resignation`), and with three or four it does not.

- **New webhook `player.resigned`** (additive), sent the moment someone resigns from a match that GOES ON: `{ sessionId, matchId, playerId, reason: 'resignation', game, mode, matchType, players }`. `sessionId` is the RESIGNER's own session (not the first player's), so a tenant that holds a stake for that player can settle it. Sent once per resignation. Not sent when the resignation ends the match (`game.ended` says it all), and not sent for a player who already holds a finishing place (leaving costs them nothing; they are paid their place when the match ends). An inactivity forfeit does not send it: that player may come back.
- **katika-server** settles that player's bet as a loss at once (`handlePlayerResigned` in `webhooksController.js`; the reason `resigned_early` is kept on the bet, with `meta_data.resigned = true`). A bet that is no longer `placed` is what frees the player in the app (`GET /api/game/session` answers `active: false`). The pot is unchanged: it is worked out from the table size on the bets (stake x seats), so their lost stake stays in what the winners take. At the match end the resigner is not settled again, but is still counted at the table for the pot, the bots' side and the ratings. A stopped (cancelled) match refunds only the stakes still placed.
- A redelivered `player.resigned` finds no placed bet and does nothing. The webhook is signed like every other.
- Needs the game server restarted (the event comes from it) and katika-server restarted.
