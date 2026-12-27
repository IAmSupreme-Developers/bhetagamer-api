# @beta-gamer/connect4: status

Package version 0.1.0. Last updated 4 Dec 2026. Built to match the finished tictactoe package (same layout, scripts, vectors format) and to stay framework-agnostic.

## What is done (all "ran")

- Source: src/{types,rules,board,game,connect4,index,version}.ts. Pure TypeScript, no dependencies, no Math.random or Date.now, no Node built-ins. State is plain JSON and never mutated.
- `pnpm test` equivalent (`tsx --test test/*.test.ts`): 394 tests pass. They cover rules, all four win directions for both discs, draws, win-on-last-disc, line longer than the win length, variants (3x3/3, 4x4/3, 5x5, 8x9, 3x7, 1x4), bad input, seeded random games on 7 board sizes, the class, README-vs-RULES, framework snippets, and 363 vectors.
- Differential test (`test/differential.test.ts` against reference/Connect4Engine.ts, a verbatim copy of the server's original engine, sha256 in reference/README.md): 1,500 random games move by move (including junk and full-column input) and 20,000 random boards, reachable or not, all give the same landing cell, board, turn, winner, winningCells and draw flag as the original.
- `tsc --noEmit` passes; declaration emit works (checked with tsc 6.0.3 after adding rootDir to tsconfig).
- Bundles: ESM, CJS and IIFE bundles built with esbuild 0.28 (the engine under tsup), each loaded and called successfully; about 8 to 10 KB unminified; no banned APIs in the output.

## Not run (needs network or other repos)

- `pnpm build` with tsup itself and the dist/*.d.cts files (tsup is not installed here). The tsup config adds an `iife` format with global `BetaGamerConnect4` for plain script tags.
- `npm pack`, publish, CI, and a bundler smoke test in a real app.
- Server and client integration (below).

## Decisions and differences from the packages guide

- Move field is `column` (the guide's draft said `col`): it matches the existing `game:move` payload, so nothing is renamed on the wire.
- No `lastCell` in state. The server stores only `board` and `currentPlayer`, and status() scans every window in the original order, so `winningCells` equals the server's even for a longer line or two lines at once.
- `winLength` may be 2 up to the larger of rows and cols (the guide's text said both "at least winLength" and "larger than both rejected"; this follows the second). Rows and cols are 1 to 20.
- `initialState` throws RangeError for impossible settings; `undefined` or `null` means the standard value.
- applyMove rejects with `game_over` first (the old engine had no such check; the handler relied on the room state), then `bad_column`, then `column_full`. The old engine had one combined failure (-1).
- Extras: `drop`, `landingRow`, `cellIndex`, `cellRowCol`, `mirrorColumn`, `mirrorIndex`, and `landing` in each vector's expectation.

## Server integration notes (for whoever does it)

- Only `src/lib/games/connect4/socket-handlers.ts` imports the engine (types `Board` and `Player` come from it too, so keep those exports if the old file stays as an adapter). It builds `new Connect4Engine()` at start (line ~83), on every move (`loadState(board, currentPlayer)` then `dropPiece(column)`, line ~275) and on reconnect (line ~397).
- Old strings to keep: `'Not your turn'` (handler), `'Invalid move - column full or invalid'` for any rejection, game-over reasons `'Four in a row!'` and `'Board full - Draw'`, and `winningCells` in the game:over extras.
- Map to the package: `state = { rows: 6, cols: 7, winLength: 4, board, turn: currentPlayer }`; `applyMove(state, { column: data.column })`; landing cell is `events[0].index` (the old `position`).
- Add `rulesVersion` to game:started and game:reconnected as an optional field.

## Observed, not changed

- The handler records each move as `{ column, position, playerId }` in the room's move history, while PlayerGrader casts the record's moves to `number[]` and BotTrainer reads them as numbers. Check that before relying on either for Connect 4 records.
- No license file yet (same as tictactoe); the package is not marked private.

## Added 27 Dec 2026: match record

- `buildMatchRecord(moves, config?)` replays the columns played from a fresh game and returns `{ ok: true, record: { moves, snapshot, rulesVersion } }`, or `{ ok: false, reason, at }` naming the first illegal move. Same idea and shape as the tictactoe package. The board settings travel in `snapshot` (`rows`, `cols`, `winLength`).
- Tests (ran): `test/match-record.test.ts`, 6 tests including 400 random games checked against the original engine in `reference/` (same final board and result, and replaying the record gives the snapshot back). Mutation-checked four ways (wrong `at`, snapshot not final, moves kept by reference, last move skipped): each fails tests.
- Server: `src/lib/games/connect4/socket-handlers.ts` registers the record so the `game.ended` webhook carries `moves`, `snapshot` and `rulesVersion`; `test/connect4-webhook-moves.test.ts` (5 tests, mutation-checked three ways).
- Still not done: publish to npm (owner), app and bots integration of the published package.

## Next steps

1. Run `pnpm install && pnpm build` where network exists, and `npm pack --dry-run` (expect only dist, vectors, README.md, package.json).
2. Server adapter (notes above), then add the package's vectors to a server test.
3. Client: any framework, per the README (instant local move, snap back to the server's state).
4. Owner: license, then publish.
