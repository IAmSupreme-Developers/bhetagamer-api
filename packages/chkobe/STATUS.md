# @beta-gamer/chkobe: status

Written 4 Dec 2026. Read this first if you are continuing the work.

## Changed 1 Jan 2027 (0.3.0): a hand of 6 at most, a table of 2 to 8 single players (owner's decision)

- **The most anyone is dealt is 6** (`CHKOBE_MAX_HAND`, exported), and the shipped `initialHandSize` is 6 (it was 7). `dealPlan` brings any hand asked for down to 6 and still cuts it to what the deck can deal. 6 is the largest hand that works at every table from 2 to 8 players (8 x 6 = 48 of the 53 cards that can be dealt; 7 each would need 56). **This is a change players will see: a 1v1 is now dealt 6 cards, not 7.** Version 0.3.0 (0.x: a breaking change goes in the minor; say if you want 1.0.0).
- **A tenant may ask for fewer** with `gameRules: { initialHandSize: n }` (the server reads it in `src/lib/games/chkobe/hand.ts`; a whole number of 1 or more, brought down to 6; anything else is ignored). Before, a tenant could not set the hand at all.
- **The table is 2 to 8 players, one to a group** (the server refuses a team at the door for now; `GAME_TABLES.chkobe` in `src/lib/games/shared/game-configs.ts`). The team machinery in this package (one side, one place, a teammate resigning) is unchanged and still tested; it comes back by widening that one entry.
- **The one deliberate difference from the original engine**: the original deals as many cards as its rules say (7); the new one never more than 6. The comparison tests (`test/differential.test.ts`, `match-record`, `reveal`, and the server's `test/chkobe-engine.test.ts`) give both engines a hand of 6 and compare everything else exactly; the difference itself is pinned in `test/chkobe-deal.test.ts`.
- **Repeatable tests**: `differential`, `match-record` and `reveal` seeded only the shuffle of a NEW game, so the shuffle that refills the draw pile in the middle of a game used the real `Math.random` and coverage counts ("more than 5 games ended by this win condition") changed from run to run and failed about 1 run in 3 with the new hand. `seedGlobalRandom(1)` at the top of each file makes every run identical. Package suite: 345 of 345, eight runs in a row.

## What is done (all "ran")

- The package: `canPlay`, `legalPlays`, `mustDeclareCheck`, `applyPlay`, `drawPlan`, `applyDraw`, `applyPenalty`, `declareCheck`, `removePlayer`, `isChkobeTable`, the `Chkobe` class, the shipped `CHKOBE_RULES`, `RULES_VERSION`. Pure, no dependencies, plain JSON. It typechecks (`tsc --noEmit`).
- **Differential test** (`test/differential.test.ts`): 840 random games on seven rule sets are played on the ORIGINAL engine (`reference/`), and after every step (plays, draws, "check", penalties, a player leaving, and batches of refused moves) the package's table equals the original's, and so does every answer. Five deliberate bugs put into the package were each caught.
- 35 hand-written scenario tests (`test/rules.test.ts`) and 313 vector tests (`vectors/chkobe.json`, 312 cases recorded from the original engine, so they do not depend on this package).
- **Server wired** (in the server repo): `ChkobeEngine` no longer contains table rules. It keeps the deck, hands, shuffles and bot bias, and calls this package for everything else. `src/lib/games/chkobe/rules.ts` re-exports the package. `test/chkobe-engine.test.ts` runs the new engine and the original side by side with identical random numbers and requires the whole hidden state (deck, every hand, discard pile, teams) to be identical after every step, over 280 games including bots with bias on. Four deliberate bugs in the wrapper were each caught.
- `rulesVersion` is sent in `game:started` and in the reconnect payload (extra field; old apps ignore it).

## Not run (needs network or other repos)

- `pnpm install`, the `tsup` build (so the exports map and the global script bundle are untested), the Metro smoke test, `next build`, the rest of the server test suite (it needs `socket.io`, `jsonwebtoken`, `uuid` and `next`, which were not installed), and a live game. The handler change is checked only by a typecheck.
- No client uses the package yet (the Expo app and the SDK frontends were not touched).

## Decisions and differences from the packages guide

- **Boundary.** The guide said the package should cover plays on public state, with draws, shuffles and the check penalty staying on the server. That is what is here, plus the *table effect* of a draw, a penalty and a player leaving (turn order, pickups, hand counts), which need no hidden information.
- **Table size is decided by the deck (added 1 Jan 2027, owner's instruction).** `dealPlan(playerCount)` in `src/deal.ts` works out how many cards each player gets for ANY number of players: the rules' 7, or fewer so that everyone has the same and one card is left to turn up (54-card deck: up to 7 players 7 each, 8 players 6, 9 players 5 ...). A table that cannot be dealt (54 players or more, or fewer than 2) fails to start (`ChkobeEngine` throws `chkobe_cannot_deal:...`, the handler tells the sockets `CANNOT_START`, a hosted start answers 422). `CHKOBE_MAX_PLAYERS` is now 8 (up to 4 groups of 2) and is only the usual table, not a gate. Up to 7 players the deal is exactly as before (the differential test still passes). Observed, not changed: the starter is the first plain card, and any special card drawn before it is thrown away, so a deal can be a few cards short of 54. Only if the leftovers are all special cards the deck is shuffled and dealt again.
- **Player limits (open decision D4, older note).** `CHKOBE_RULES` said 4 to 8 players while the matchmaker config and the docs say 2 to 4. The package uses 2 to 4 (`CHKOBE_MIN_PLAYERS`, `CHKOBE_MAX_PLAYERS`, matching the match config). Nothing in the server read the old values, but the `rules` object sent in `game:started` now says 2 and 4. A test fails if the config and the package disagree. If the owner meant something else, change it in one place.
- **Moves after the game is over** are now refused (`game_over`). The original engine kept accepting them; the handler already blocks them.
- **A table is its own type** (`ChkobeTable`, the server's `publicState` minus hands). The server's full state type (with decks and hands) stays in the server.
- `weighted_score` is supported, but only if the caller passes every hand (`hands`); otherwise `applyPlay` answers `hands_required`. The server always passes them.

## Server integration notes

- Done as described above. The wrapper is `src/lib/games/chkobe/ChkobeEngine.ts`; to see exactly what stayed on the server, read what is NOT delegated: `initState` (dealing), `drawFromDeck`, `drawFavorable`, `findFavorableCardIndex`, `reshuffleDeck`, `getPublicState`.
- The `reference/` folder holds the original engine (sha256 of the original files is in `reference/README.md`). Keep it until the package has been in production for a while, then delete it with the two differential tests.
- Hand-off for the Expo app: use `legalPlays(publicState, myHand, myId)` to grey out cards and `applyPlay` for an instant play; keep the server answer as the truth (roll back on `error`). Never try to predict a draw. The app also needs to send `declareCheck: true` when `mustDeclareCheck` says so.

## Observed, not changed

These come from the original engine, are verified by running it, and are reproduced exactly (the differential test would fail otherwise). Each is a rules question for the owner, not a package bug.

1. **Resolved (owner's rule, 25 Dec 2026): jokers are not wild.** The original engine let a joker go on anything, even on a pickup you owe (where it changed nothing and kept the turn, so jokers could be dumped one by one). The shipped `CHKOBE_RULES` now follow the owner's rule: a joker is red or black, a red joker (hearts and diamonds) goes on a red card and a black joker (spades and clubs) on a black card, and either goes on any joker; a joker cannot be played on a pickup you owe. The old behaviour stays available as `wild: true` on `specialCards['JOKER']` (the differential test and the vectors run with it, because they compare against the original engine). The variant where a joker may go onto a waiting 7 and/or joker whatever the colour is rule data: list `'JOKER'` in that card's `stackableWith`, `counters` or `passers`. Which of the three the owner wants (the joker adds its 4, cancels the pickup, or passes it on) is not decided yet; it is tested for `stackableWith`.
2. **In `last_standing` a finished player is not skipped.** Turn order ignores who has finished, so a player with 0 cards still gets turns and has to draw. Shipped rules use `first_empty`, so this does not affect live games.
3. **Removing a player who is not on turn can leave a pickup aimed at a seat that no longer exists**, after which the original engine's `canPlay` throws. The server only ever removes the player on turn (the AFK timer), so this cannot happen today; the differential test only removes the player on turn for that reason. The package returns `false` instead of throwing.
4. A draw always ends the turn, even if the card drawn could be played.
5. The check penalty is held in the handler (`pendingCheckPenalty`); if the player draws instead of playing, it stays pending until their next play.
   **Fixed 25 Dec 2026:** until then the penalty was never charged. The handler set the flag after `updateGameState()` had saved the room, on an object the room no longer held (it builds a new one), so it was lost. The play now goes through `src/lib/games/chkobe/play-step.ts`, which records the flag before saving and refuses a bad play before charging anything (`test/chkobe-play-step.test.ts`). Decision made there: "second to last" is still judged after the penalty card is drawn, but a play that pays a penalty does not create a second one, because a player holding one card who owes a penalty would otherwise owe again after every play and could never win (a page cannot offer Check! to someone holding one card).

## Next steps

1. Owner: confirm the player limits (D4) and decide on items 1 and 2 above.
2. `pnpm install`, then `pnpm -r test`, `pnpm build` for this package, and play one live game of chkobe on the server.
3. Client work (Expo app, web client): highlight with `legalPlays`, predict plays with `applyPlay`, roll back on error.
4. License decision (D1) before publishing.

## Added 27 Dec 2026

- Reviewed first: package suite 362 of 362 and `tsc` clean before the change; no banned APIs in `src`; the reference engine is the documented copy of the original (hashes in `reference/README.md`).
- `buildMatchRecord(setup, moves)` (`src/record.ts`, exported): replays the public actions (`play` with the full card and any declared suit, `draw` and `penalty` with the count, whether the discard pile was reshuffled and the deck size after, `check`, `remove`) from the public table as dealt, with the teams and the rules, and returns `{ ok: true, record: { setup, moves, snapshot: { table, groups }, rulesVersion } }` or `{ ok: false, reason, at }`. A record never contains a hand or the deck. `weighted_score` cannot be recorded (a play that could settle it needs every hand): such a play answers `hands_required`.
- Tests (`test/match-record.test.ts`, 12): every game of six rule sets (the shipped one and the variants of the differential test) is played on the ORIGINAL engine, the public actions are noted as they happen, and the record built from them ends on exactly the original engine's public table and teams; illegal actions, actions after the end, no hands in the record. Eight mutations each fail tests. Package total 374.
- Server: the room keeps `setup` and `actions` (plain JSON, next to the engine); `play-step.ts` and the draw handler log them; `game.ended` carries `moves`, `setup`, `snapshot`, `rulesVersion`. Origin and abort wired like the other games. A room started before the log existed, a log that does not replay, or a `weighted_score` room falls back to the public table.
- Not done: publish (not on npm; the package has no licence), the app's optimistic play and the bots engine swap (both after publishing).

## Added 29 Dec 2026 (0.2.0): the reveal

- `src/reveal.ts` (exported): `ChkobeReveal` (`dealt` per player, `drawn` per draw or penalty action), `handsOf`, `verifyReveal`, `revealFor`, `isDeckCard`. The public record is unchanged; the reveal is a separate, additive thing the server sends to the tenant only, so a game review can know what a player held. Version 0.1.0 to 0.2.0 (minor, additive); vectors regenerated (the only change is `rulesVersion`).
- Tests (`test/reveal.test.ts`, 11): 60 games on each of five rule sets are played on the ORIGINAL engine (which holds the real hands); the cards are noted as they are dealt and drawn, and `handsOf` must give back exactly the real hand of every player before every action (more than 3,000 hands per rule set). Also: a cut reveal (`revealFor`) still verifies, every kind of broken reveal is refused with its reason and index, no card in two hands, the final hand count must match the table.
- Not done: publish (the owner does).

