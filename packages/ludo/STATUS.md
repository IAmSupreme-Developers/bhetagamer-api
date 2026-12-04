# @beta-gamer/ludo: status
Plan: @beta-gamer/ludo stage-by-stage implementation plan, 4 Dec 2026 (guide: @beta-gamer packages implementation guide, 4 Dec 2026).
Package version: 0.1.0 (private). Last updated: 2026-12-04 (session 2, Stage 4)

## Stage table
| Stage | State | Evidence (command, result, ran or read only) |
|---|---|---|
| 0 | done | `npx tsx reference/experiments/run-all.ts`: 28/28 Appendix A checks pass (ran). Ring checksum b390cec16b92bc48 reproduced from RED_ARM + rotate90 (ran). Line counts match plan: LudoEngine 544, rules 110, socket-handlers 629 (ran, wc -l). Server `pnpm test` NOT run (no node_modules, no network) |
| 1 | done | `tsx --test test/board.test.ts test/layout.test.ts test/rules.test.ts`: 23/23 pass (ran). `tsx scripts/gen-layout.ts --check`: ring matches RED_ARM + rotate90 (ran). Ring checksum b390cec16b92bc48 asserted in a test (ran). `tsc` on src only: clean (ran; test files not typechecked, @types/node missing) |
| 2 | done | `tsx --test test/movement.test.ts`: 18/18 pass incl. differential part 1: 8,577 random (state, die) pairs, legalTokenMoves equals reference movableTokens on all (ran). Full suite 41/41 (ran). `tsc` src only clean (ran) |
| 3 | done | 3a: engine + 33 hand tests. 3b: src/wire.ts + test/wire.test.ts (57), differential harness test/differential.test.ts. `LUDO_DIFF_GAMES=2000` per cell, 6 rule sets x 2/3/4 players = 36,000 games, 0 differences (ran, one rule set per call; run was before the harness stall-handling edit, which was then re-run at 150/cell and 100/cell: 0 differences). Harness proven to catch two injected bugs (ran) |
| 4 | done except `npm run verify` as a whole | src/ludo.ts, src/index.ts, src/version.ts (generated), scripts/gen-version.ts, gen-readme.ts, check-hermes.mjs, README.md (generated). Full suite 167/167 (ran, differential at 100/cell for speed). gen:layout --check, gen:readme --check, check:hermes clean (ran). 28/28 reference scenarios (ran). `tsc` on src only clean (ran). NOT run: `npm run typecheck` over tests/scripts (no @types/node), `npm run build` (no tsup), Hermes check on a real Hermes runtime |
| 5 | not started | |
| 6 | not started | |
| 7 | not started | needs server repo; later session |
| 8 | not started | needs Expo repo; later session |
| 9 | not started | blocked by O1 |
| 10 | not started | needs owner approval per item |

## Environment
- node v22.23.5, npm 10.9.9, pnpm 10.28.0, tsx and tsc available globally (tsc version in log).
- tsup: NOT installed. cross-env: NOT installed. @types/node: NOT installed. No node_modules in the package.
- Network: no (package installs refused). The owner will run installs on their machine and report problems.
- Server repo available: yes (read only, zip). Expo repo available: yes (read only, zip).

## Decisions answered by the owner
- 2026-12-04: Guide attached and read. Work proceeds in small sub-stages, STATUS.md and the plan docx updated after each; scope for now is Stages 0 to 6 (package only).
- 2026-12-04: Tooling (tsup, cross-env, @types/node) will be installed by the owner on their machine; Claude works around gaps here and labels them unverified.
- O1 to O5: not answered. Defaults apply: O1 do not publish (package stays "private": true); O2 packages/ludo in the server repo (no sibling packages exist); O3 server side first; O4 parity, no defect fixes; O5 no rotateForSeat.

## Open questions for the owner
- None blocking Stages 1 to 6. Non-blocking, owner decision wanted:
  1. Test runtime: plan's default of 500 games per cell takes about 4 minutes on one core. Keep, or lower the `npm test` default (e.g. 100) and keep 2,000 for `test:diff:full`?
  2. `resolveRules` accepts any finite `tokensPerPlayer` (negative, fractional, huge). Not changed (Stage 1 behaviour). Clamp it?
  3. `fromWire` strictness choices (token cap 16 per player, `finished` must equal position 57, `rolled` must equal dice != null): keep?
  4. `Ludo.turn()` returns the current player's id (not the colour). Say if you prefer colour.

## Deviations from the plan
- package.json devDependencies also lists cross-env (plan's test:diff:full script uses it) and @types/node (tests import node:test, needs types for `tsc --noEmit`). Plan listed only typescript, tsup, tsx.
- Plan 6.4 says 200 seeded playouts; guide 4.10 says 500. Will run 500 (satisfies both). Plan wins on everything else for Ludo.
- Guide section 14 names the board exports RING_CELLS, HOME_STRETCH, HOME_SLOTS, CENTER_CELL and shows legalTokenMoves(state, dice). The plan (which wins for Ludo) uses LAYOUT_15 + cellFor/ringCell and legalTokenMoves(state, rules). Following the plan. Could add the guide's four named tables as additive aliases of LAYOUT_15 parts if the owner wants them (not done).
- Plan section 1, "The model to copy", contains the owner's own explanation pasted into the middle of a sentence ("chess.js is the single" ... "source of truth for chess on both sides."). No effect on the build.

- Plan Stage 1 test list says nothing about the centre; observation logged: the last stretch cell of every colour (e.g. red [7,5]) is 2 cells from CENTER [7,7], so the finish jumps over one unused cell. This matches the Expo drawing; not a defect, test pins it.
- tsc here is version 7.0.2 (not 5.x as the guide's "typescript ^5" implies); only src was typechecked.

## Handoff log (newest at the bottom)
### 2026-12-04, session 1
- Done: Stage 0. Created packages/ludo skeleton (package.json, tsconfig.json, tsup.config.ts, .gitignore, test/helpers/reference.ts with forceRoll and mulberry32). Copied originals into reference/ per the plan table with SOURCES.md (sha256 of unmodified originals), reference/README.md; wrote reference/experiments/run-all.ts covering every Appendix A scenario.
- Ran: `tsx reference/experiments/run-all.ts` -> 28/28 pass. Ring checksum via node script -> 52 cells, 52 unique, b390cec16b92bc48. `wc -l` of originals matches the plan.
- Not run or unverified: server `pnpm test` baseline (no deps/network); tsup build; `tsc --noEmit` (no @types/node yet); Metro/Expo anything.
- Decisions taken: see deviations above. Reference/expo Appendix B tables match LudoBoard.tsx STRETCH, HOME_SLOTS, CENTER (read only; HOME_ORIGIN checked at Stage 1).
- Next step: Stage 1 (constants, types, rules, board topology, LAYOUT_15 and tests).

### 2026-12-04, session 1 (continued): Stage 1
- Done: src/constants.ts, types.ts, rules.ts (presets without timings, LUDO_TIMINGS and LUDO_TIMINGS_FAST, toWireRules, resolveRules, RULES), board.ts (toAbsolute, toLocal, startCell, isSafeSquare), layout.ts (LAYOUT_15 literals, cellFor, ringCell), scripts/gen-layout.ts (--check mode). Tests: test/board.test.ts, layout.test.ts, rules.test.ts.
- Ran: the three test files, 23 tests, all pass; gen-layout --check passes; `tsc -p` on src only is clean; ring checksum b390cec16b92bc48 computed and asserted.
- Not run or unverified: `npm run typecheck` over test/ and scripts/ (no @types/node); npm scripts as a whole (no node_modules); my own first test run had two wrong expectations (blue local 45 = absolute 5; stretch end is not adjacent to centre), fixed in the tests, no source change and no reference change.
- Decisions taken: resolveRules also accepts a safeSquares override (array of finite numbers) and the plan's other fields; unknown or wrongly typed fields fall back to defaults. LUDO_RULES_CLASSIC copies safeSquares so presets never share an array. cellFor and ringCell return fresh arrays.
- Next step: Stage 2 (src/movement.ts: landingPosition, stackSize, isEffectivelySafe, isBlockedByOpponent, isPathBlocked, legalTokenMoves, previewMove; unit tests and differential part 1).

### 2026-12-04, session 1 (continued): Stage 2
- Done: src/movement.ts (landingPosition, stackSize, isEffectivelySafe, isBlockedByOpponent, isPathBlocked, legalTokenMoves, previewMove; historical off-by-one comments kept), test/helpers/build-state.ts (hand-built canonical states), test/movement.test.ts.
- Ran: movement tests 18/18; whole suite 41/41; differential part 1 compared 8,577 (state, die) pairs (1,500 random states x dice 1 to 6, 6 rule sets, 2 to 4 players, hot cells to force stacks and captures; seed 20261204) with zero differences. Rolls with a forfeiting six, and states where the current player has all tokens finished, are skipped on purpose (the reference leaves movableTokens stale on a forfeit and never gives a finished player the turn).
- Not run or unverified: tests/scripts typecheck (no @types/node); npm scripts as a whole.
- Decisions taken: isPathBlocked has no wrapped branch (plain loop over local steps, which never wrap); scenario E and a test cover the 51-to-0 crossing. previewMove sixesSoFar default: state.consecutiveSixes if the die is already rolled, else +1 for a six; previewMove returns ok:false for blocked or impossible moves and for a token that is not the current player's. previewMove computes captures with the mover's own stack counted after the move, as applyMove will. Several of my first-draft test expectations were wrong arithmetic (not source bugs) and were corrected before the final run; no vector or reference file touched.
- Next step: Stage 3 (engine.ts, wire.ts, quirk tests Q1 to Q8, full differential harness). Plan says Stage 3 is about two days; propose splitting: 3a engine.ts + hand tests, 3b wire.ts + differential harness.

### 2026-12-04, session 1 (continued): Stage 3a
- Done: src/engine.ts (cloneState, initialState, applyRoll, applyMove, removePlayer, status; events incl. additive turn_passed), test/engine.test.ts (33 hand tests: Appendix A scenarios A1-A4, B, C, D, E, F, CAP, MULTI, STACK1-3, EXIT, WIN, REMOVE on the package API; rejection reasons and precedence; ranks with 2/3/4 players; flags; JSON round trip; immutability).
- Ran: `tsx --test test/*.test.ts` -> all pass (see stage table for counts); `tsc -p` on src only clean.
- Not run or unverified: differential part 2 (needs 3b); typecheck of tests/scripts (no @types/node).
- Decisions taken: applyMove checks token legality with the derived legalTokenMoves (original used the stored movableTokens; same set). rank on removal is derived from state (Q10). removePlayer on an unknown id returns a copy. Events order in applyMove: moved, stacked, captured (one per token), finished, turn_passed(move_done). D4/D5 test pins the package behaviour (homeStraightLen always 5), which intentionally differs from the original only for the unsupported override.
- Next step: Stage 3b: src/wire.ts (toWire, fromWire, LEGACY_ERROR_TEXT), test/differential.test.ts per plan 6.1 (6 rule sets x 2/3/4 players, >=500 games per cell, state-injection every 10th state), npm run test:diff:full (2,000).

### 2026-12-04, session 2: Stage 3b
- Done: src/wire.ts (toWire, fromWire, LEGACY_ERROR_TEXT), test/wire.test.ts (57), test/helpers/differential.ts (driver: 70% sensible actions, 30% random probes incl. wrong player, wrong token, move before roll; removals; state injection every 10th state loading both sides and trying every die and every token), test/differential.test.ts (18 cells + coverage guard + 2 harness-sensitivity tests), 1 Q10 test in engine.test.ts.
- Ran: 2,000 games per cell x 18 cells, 0 differences. Combined 150/cell run: 2,700 games, 999,327 actions, 98,722 injected states; captures 4,646 (71 multi), stacked 2,202, finished 12,001, three-sixes 13,860, no-move passes 187,212, removals 5,247, rejections 200,871 across all 5 reasons.
- Found by the harness (not a package bug): Q10. After a ranked (finished) player is removed, the original's in-memory finish counter is stale while the package derives the next rank from state (plan 4.5 decision). The harness re-syncs the original with loadState(getState()) in that case (what a Redis rehydrate does) and counts it; engine.test.ts pins all three behaviours.
- Found by the harness (harness artifact): removals can leave only finished players with gameOver false (removePlayer never sets it; server ends the game first, plan 3.3). The driver treats it as terminal and counts it separately.
- Deviation from plan 6.4: invariant "winners are a subset of the players" is false when a finished player is later removed (original leaves winners alone). fromWire does not require it; the playouts (no removals) still assert it.
- Decisions taken: fromWire strictness (see open questions 3). LEGACY_ERROR_TEXT has no entry for bad_dice (original never validated dice). deriveLastEvent precedence finished > captured (last) > stacked > moved > rolled; turn_passed never reported; removePlayer leaves lastEvent as it was (caller passes the earlier events).

### 2026-12-04, session 2 (continued): Stage 4
- Done: src/ludo.ts (class Ludo: roll, move, legalMoves, state, status, load, turn, isGameOver; load validates with fromWire and throws RangeError; state() returns a copy), src/index.ts (documented surface only), scripts/gen-version.ts + generated src/version.ts (RULES_VERSION = package version), scripts/gen-readme.ts + generated README.md (rules table, board table and examples come from the code), scripts/check-hermes.mjs (banned APIs, outside imports, Map/Set, top-level side effects; proven to flag each construct), tests: ludo-class (7), public-api (6: exact export list, version, README freshness, hermes pass and fail cases), playout (500 seeded games, rule sets default/CLASSIC/FAST, 2-4 players, plan 6.4 invariants, determinism).
- Ran: full suite 167/167 (differential at 100/cell); gen-layout, gen-readme, check-hermes clean; 28/28; src typecheck clean. Mutation checks: breaking capture-to-base and the rolled/dice reset were both caught by the playouts.
- Not run or unverified: `npm run typecheck` (tests/scripts), `npm run build` (tsup), `npm run verify` as a whole, a real Hermes runtime. README promises `@beta-gamer/ludo/vectors` (frozen vectors): that file is Stage 5.
- Next step: Stage 5 (vectors/ludo.json from the Appendix A scenarios + recorded games, scripts/record-vectors.ts, vector test).
