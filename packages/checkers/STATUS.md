# @beta-gamer/checkers: status

Package version 0.1.0. Last updated 5 Dec 2026. Built to match the connect4 and tictactoe packages (same layout, scripts, vectors format), follows section 9 of the packages guide, and stays framework-agnostic.

## What is done (all "ran")

- Source: src/{types,rules,board,game,wire,checkers,index,version}.ts. Pure TypeScript, no dependencies, no Math.random or Date.now, no Node built-ins. State is plain JSON and never mutated.
- `tsx --test test/*.test.ts`: 189 tests pass (40 rules, 5 differential, 2 independent-port, 5 framework examples, 137 vectors). `tsc --noEmit` passes and declaration emit works.
- Differential test against reference/CheckersEngine.ts (a verbatim copy of the server's original engine, sha256 in reference/README.md): 20,513 positions from 300 random games (108,639 moves, every one applied on both engines with identical board and turn) and 4,000 random boards full of kings and long chains (14,552 moves) give the same legal moves, results and boards. Every accepted vector also matches the old engine.
- An independent port written only from the README's "Native apps and other languages" section agrees with the package on every legal move, in the same order, over 60 games, and passes all 135 vectors. So that section is enough to port the rules to another language.
- 500 seeded random games: all end, no man ever moves backward, the piece count never rises, halfmoveClock matches an independent count (red 241 wins, black 255, 4 draws).
- Bundles: ESM, CJS and IIFE built with esbuild (the engine under tsup) and loaded; about 12 to 14 KB unminified; no banned APIs in the output.

## Not run (needs network or other repos)

- `pnpm build` with tsup itself and the dist/*.d.cts files (tsup is not installed here). The tsup config adds an `iife` format with global `BetaGamerCheckers`.
- `npm pack`, publish, CI, a bundler smoke test in a real app.
- Server and client integration (notes below).

## Decisions and differences from the old engine

- Rule defaults from the guide: D6 (captured pieces stay on the board until a chain ends) and D7 (draw after 80 plies with no capture and no man move, `NO_PROGRESS_PLIES`). D6 turned out to change nothing: a landing square always has the same row parity as the chain's start and a captured piece's square the opposite, so they never coincide (tested, and the old engine never offered such a chain in any run). D7 replaces the old "200 moves in history" check, which never fired on the server because the handler rebuilt the engine on every request and lost the history. The clock now lives in state (`halfmoveClock`).
- A move is a full turn: `{ from, path, captures }`. Two routes to one square are two moves. A move is matched against the legal moves and the matched legal move is applied, so a client can never choose what is captured (this fixes the forged-captures hole in the old makeMove).
- A king that jumps a full circle and ends on its starting square: the old engine deleted the king when the move was applied (the move had from equal to to); the package keeps it. Pinned by a test, a differential test of the old behaviour, and two vectors.
- applyMove rejects with `game_over` first (the old engine had no such check; the handler relied on the room state), then `illegal_move` for anything that is not exactly one legal move. legalMoves is empty once the game is over.
- Results: `no_moves` (the side to move has no legal move, including having no pieces), `no_pieces` (loaded position where only the mover has pieces), `no_progress` (draw). `LEGACY_REASON_TEXT` maps them back to the old strings `No valid moves`, `All pieces captured`, `Move limit reached`.
- `isCkState` also requires pieces to be on dark squares.
- Legacy helpers for older apps: `toLegacyMove` and `findLegacyMove` (a captures list only chooses between legal moves, as a set, and is never applied; routes that leave the same position are interchangeable, so the first is used).
- Extras: `toView` / `fromView` (red canonical, black sees `63 - index`), `cellIndex`, `cellRowCol`, `isDarkSquare`, `crowningRow`, `otherPlayer`.

## Server integration (done in the beta-gamer API repo)

The server no longer has its own checkers engine. `src/lib/games/checkers/move.ts` is the one place that talks to this package; `socket-handlers.ts` calls it, and `game-engine-multi/Engines/CheckersEngine.ts` is deleted (a verbatim copy lives in `reference/` for the differential test).

- Room data is plain JSON: `{ board, currentPlayer, halfmoveClock, playerColors, winner, isDraw, ... }`. The `engine` field is gone. Rooms created before this change have no `halfmoveClock` and start counting from 0.
- `game:get_moves` still answers `game:valid_moves { position, moves }` with moves in the old `{ from, to, captures? }` shape.
- `game:move { roomId, move, playerId }` still takes the old shape, and also the package's `{ from, path, captures }`. The move is matched against the legal moves and the legal move is applied, so forged capture lists are refused (`Invalid move`).
- `game:move:made` and the move record now carry the move that was applied (old shape) instead of echoing the client's raw object.
- Game over keeps the old wording through `LEGACY_REASON_TEXT` (`No valid moves`, `All pieces captured`, `Move limit reached`). The draw rule is the package's 80 plies, not the old 200 moves in history.
- `rulesVersion` is sent in `game:started` and in the reconnect payload (optional field).
- Tests: `test/checkers-move.test.ts` (17 tests: old-shape and new-shape moves, the forged-capture hole, game-over wording, draw clock, old rooms without a clock, corrupt boards, 400 random games against the original engine, and every shared vector through the server's move step).

Not covered by an automated test here: a live two-client game over real sockets (the repo's integration tests need the full install).

## Observed, not changed

- No license file yet (same as the other packages); the package is not marked private.
- The Expo app has a hand-copied engine (`lib/games/checkers/CheckersEngine.ts`, marked as kept in sync by hand) that still has the old behaviour (including the circle-jump king deletion). It only affects local prediction, since the server decides, but it should be replaced by this package.

## Added 27 Dec 2026

- Owner decision D7 confirmed (27 Dec 2026): the draw after 80 plies with no capture and no man move stays as it is. (CLAUDE.md's decision table still says "not confirmed"; it was not edited.)
- Independent check by a second session: a separate move generator written from the README rules only agreed with `legalMoves` on all 20,513 positions of 300 seeded random games; forced capture, piece counts and refusing forged capture lists all held. The reference engine's sha256 matches the last committed version of the deleted original in git history.
- `buildMatchRecord(moves)` (`src/record.ts`): replays whole turns from the opening, in the package shape or the old `{ from, to, captures? }` shape (or mixed), and returns `{ ok: true, record: { moves, snapshot, rulesVersion } }` or `{ ok: false, reason, at }`. `test/match-record.test.ts`: 7 tests including 300 random games checked against the original engine; five mutations each fail tests.
- Server: the `game.ended` webhook keeps `moves` exactly as before and adds `snapshot` and `rulesVersion`. Origin and abort wired like tictactoe and connect4 (`test/checkers-abort.test.ts`).
- Still not done: `npm install` inside `packages/checkers` (no local `node_modules`, so `pnpm build`/`prepublishOnly` cannot run yet), the tsup build, publish, licence, app and bots integration of the published package.

## Next steps

1. Run `pnpm install && pnpm build` where network exists, and `npm pack --dry-run` (expect only dist, vectors, README.md, package.json).
2. Play a live game against a running server (two sockets) as a final check; the server side is covered by `test/checkers-move.test.ts` only.
3. Client: any framework, per the README (tap to move, instant move, snap back to the server's state); an app with its own copy of the old engine can delete it.
4. Owner: license, then publish.
