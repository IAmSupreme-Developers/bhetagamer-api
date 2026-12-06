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
- Legacy helpers for older apps: `toLegacyMove` and `findLegacyMove` (a captures list only chooses between legal moves, as a set, and is never applied; two routes it cannot tell apart give `ambiguous`).
- Extras: `toView` / `fromView` (red canonical, black sees `63 - index`), `cellIndex`, `cellRowCol`, `isDarkSquare`, `crowningRow`, `otherPlayer`.

## Server integration notes (for whoever does it)

The server code is `src/lib/games/checkers/socket-handlers.ts` plus `game-engine-multi/Engines/CheckersEngine.ts`.

- Store only `{ board, turn, halfmoveClock }` (map `currentPlayer` to `turn`) in CheckersGameData and drop the `engine` field and every `loadState` call (startRoom builds the engine near line 72; `game:get_moves` and `game:move` rebuild it around lines 277 and 289).
- `game:get_moves` keeps its reply `game:valid_moves { position, moves }`: send `legalMoves(state, position).map(toLegacyMove)`.
- `game:move { roomId, move, playerId }` keeps its old shape. Use `findLegacyMove(state, data.move)` when the move has no `path`, or the move itself when it has one, then `applyMove`. Keep the old error text `'Invalid move'` for any rejection.
- `game:move:made` currently echoes the client's raw `move`; send `toLegacyMove` of the move that was actually applied so old apps keep working.
- Game over: replace `checkGameOver()` with `status(state)`; the reason forwarded to emitGameOver becomes `LEGACY_REASON_TEXT[reason]`, and the winner is the player whose colour matches `winner`.
- Add `rulesVersion` to `game:started` and the reconnect payload as an optional field.
- An app that hand-copied the old engine (the Expo app has lib/games/checkers/CheckersEngine.ts, marked as kept in sync by hand) can delete it and use the package.

## Observed, not changed

- The handler records `{ move: data.move, playerId }` in the room's move history as sent by the client. After this change `data.move` is whatever the client sent (old or new shape); record the applied move instead.
- No license file yet (same as the other packages); the package is not marked private.

## Next steps

1. Run `pnpm install && pnpm build` where network exists, and `npm pack --dry-run` (expect only dist, vectors, README.md, package.json).
2. Server adapter (notes above), then add the package's vectors to a server test.
3. Client: any framework, per the README (tap to move, instant move, snap back to the server's state).
4. Owner: license, then publish.
