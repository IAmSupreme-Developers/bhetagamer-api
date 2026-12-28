# @beta-gamer/chess: status

Package version 0.3.0 (0.3.0 adds game review, see below; 0.2.0 turned repetition on; 0.1.0 had it off). Written 28 Dec 2026. Same layout, scripts and vectors format as the sibling packages. `chess.js` is a peer dependency (the server and the app use 1.4.0).

## Game review, added in 0.3.0 (29 Dec 2026; additive, nothing existing changed)

`src/analysis.ts`: `analysisPositions`, `rateGame`, `rateMatchRecord` and the small pure helpers (`winChance`, `moveAccuracy`, `labelFor`, `gradeFromAccuracy`, `performanceFromAcpl`, `toCp`). It turns engine evaluations into per-move labels, each player's accuracy, average centipawn loss, grade 1 to 5 and performance rating, and match details (result, time per move, biggest swing). The engine is NOT in the package; the bots service runs Stockfish (`src/analysis/` in betagamer-bots, `POST /analysis/chess`).

- Ran: `tsx --test test/*.test.ts` 66 pass (17 new in `test/analysis.test.ts`: curve values, label and grade boundaries, both colours, mate handling, best-move flag, rejections, match record, no mutation, a 40-game random property check); `tsc --noEmit` passes; `tsup` build (dist rebuilt); vectors regenerated (only `rulesVersion` changed, checked). Mutation check: 19 deliberate breaks, the first run left 4 alive (the best-move mark stripping, a zero swing, the grade-4 boundary, the evaluation-count check); tests were added and all 19 now fail the suite.
- Uses `Math.exp`/`Math.log` (not bit-identical across JS engines). A report is computed once on a server and stored, never recomputed on a client to agree with it, so this is fine here; rules code still avoids them.
- `performanceRating = 3100 * e^(-0.01 * acpl)` (kept 100 to 3000) is a rough curve and NOT calibrated against real ratings. Accuracy per move is Lichess's `103.1668 * e^(-0.04354 * loss) - 3.1669`, averaged (Lichess weights moves by volatility; this does not).
- Not done: the platform calling the review after a match and storing it on the game record (see the bots service endpoint); other games' reviews; calibration of the rating curve.

## What it is, and what it is not

chess.js remains the rules engine. This package covers what the server needed besides it: bounded per-match config (clock, increment, AFK warning and timeout, automatic moves before a forfeit, repetition), move playing with the board's result in the server's words, the clock arithmetic, and the match record. Other games' packages hold their rules because client and server must agree; here chess.js already does that, so the package is small on purpose.

## Done (all ran)

- `tsx --test test/*.test.ts`: 47 tests pass (0.2.0); `tsc --noEmit` passes. They cover: config defaults equal to the server's old numbers, bounds, AFK precedence, junk; move playing against the ORIGINAL handler logic (see below); perft of five well-known positions (independent oracle: published node counts); the four ways a game ends on the board; castling, en passant, promotion; refusals; repetition on and off; `autoMove` legality, determinism and frozen values; clocks; the record (80 random matches with resignations, timeouts, AFK, leaves, draws, increments and flags, compared with an independent chess.js game: position, whole-game PGN, clocks); every ending's winner and reason; hygiene scan of `src` (no `Math.random`, `Date.now`, `structuredClone`, `.at(`, `Object.hasOwn`, Node built-ins); the exact export list; frozen vectors (24 configs, 1,894 moves, 25 records).
- **Differential against the original** (`test/original.test.ts`): the original handler's move logic (`reference/handlers/game-move.ts`, hash in `reference/README.md`, equal to git history) is re-stated line by line; over 60 random games (7,131 plies) the package gives the same acceptance, move, position, flags and ending, and the same for object inputs and for junk and illegal inputs. Random games rarely end (1 checkmate in 7,131 plies), so the endings are covered by `test/moves.test.ts` instead.
- **Mutation check** (16 deliberate breaks, each restored and compared with `cmp`): the null-move guard; stalemate wording; checkmate winner; repetition always counted; `autoMove` order; `flipSquare`; flag winner; `at` off by one; repetition ignored in the record; resign winner; last action skipped; increment not added; flag at zero; warning not bounded; repetition on any truthy value; auto moves not bounded. 15 failed tests on the first run; the 16th (`autoMove` order) did not, so the frozen-values test was added and then it fails too.

## Observed in the original (pinned in `test/original.test.ts`); both are now fixed

1. ~~The server's own `pgn` is only the last move~~ **Fixed 28 Dec 2026 with the owner's OK.** The original rebuilt `new Chess(fen)` for every move, so `chess.pgn()` held only the move just made, under a FEN header, and tenants received that in `game.ended` (`result.pgn`) and `game:over`. The `pgn` field (same name, same places) now holds the whole game, built from the moves played (`play.ts`, `wholeGamePgn`). The original behaviour is still pinned in `test/original.test.ts` as what the ORIGINAL did.
2. ~~Threefold repetition could never end a game~~ **Changed in 0.2.0 (28 Dec 2026, owner's decision): it is a draw by default.** The original could not see it, because the server rebuilt the game from the FEN for every move (history is empty after `new Chess(fen)`). The server now passes the moves played so far to `tryMove` (`earlier`), so repetition is seen; `repetition: false` in a match's `gameRules` turns it off. A room without a move log (started before the log existed) is still read from the FEN alone. The original behaviour is still pinned in `test/original.test.ts` as what the ORIGINAL did.

## Changed on purpose (needs the owner's OK)

- **The null move is refused.** chess.js accepts `--` (and `null`) as a "null move" that passes the turn; the original handler passed it straight to chess.js, so any player could skip their turn at will (a way to escape zugzwang, or to run the opponent's clock). It is now `Invalid move`.
- The server's `game:resign` ignored the room state, so a resignation after the game had ended (or been stopped) reported `game.ended` again. It now returns when the room is neither playing nor paused. (Server, not package.)

## Not run

- `pnpm build` with tsup itself, `npm publish`, a bundler or Metro smoke test, Hermes. No licence field (decision D1 is open).
