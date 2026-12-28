# @beta-gamer/chess

A thin, framework-free helper around [chess.js](https://github.com/jhlywa/chess.js) for beta-gamer. **chess.js stays the rules engine** (legal moves, check, checkmate, stalemate, draws); this package adds what a game server and its tenants also need:

- `resolveChessConfig(gameRules, afkConfig?)`: the clock, increment, AFK warning and timeout, automatic moves before a forfeit, and repetition, from a tenant's `gameRules`, bounded, with defaults equal to what the server always used.
- `tryMove(fen, input)`: play one move on a position (SAN or `{ from, to, promotion }`), with the result of the board (checkmate, stalemate, draw) in the words the server uses.
- `afterMove(clocks, mover, elapsedMs, config)`: the clock arithmetic (time taken, increment, flagging).
- `buildMatchRecord(setup, moves)`: replays a finished match with chess.js and returns the record a tenant keeps: the moves, the whole game as PGN, the final position, the clocks and the result.
- `legalMoves`, `autoMove`, `flipSquare`, `replay`.

Pure: no clock, no randomness, no sockets, no timers. `chess.js` (^1.0.0) is a peer dependency. The server owns the timers.

## Config

```ts
resolveChessConfig({
  initialMs: 180_000,        // each side's clock (default 600000; 10 s to 3 h)
  incrementMs: 2_000,        // added after each move that does not flag (default 0)
  maxAutoMoves: 2,           // automatic moves in a row for an AFK player before they forfeit (default 0 = forfeit at the AFK timeout)
  repetition: false,         // threefold repetition is a draw (default true since 0.2.0; false = never)
  afk: { warnMs: 20_000, timeoutMs: 30_000 },   // default 60 s and 90 s
});
```

Anything missing, not a number or out of range is ignored or cut to the bounds on its own; it never throws.

## Record

`buildMatchRecord({ config }, actions)` where an action is `{ type: 'move', move, elapsedMs, auto? }`, `{ type: 'timeout' }`, `{ type: 'afk' }`, `{ type: 'resign', color }`, `{ type: 'draw' }` or `{ type: 'leave', color }`. It returns `{ ok: true, record: { setup, moves, snapshot, rulesVersion } }` or `{ ok: false, reason, at }` (`at` = index of the first action that is not legal). A move that flags the mover's clock loses on time even if it gives checkmate.

## Game review (0.3.0)

The package rates a finished game from engine evaluations. It has no engine of its own: an engine (Stockfish, in the bots service) is asked about each position and the answers come here.

```ts
const positions = analysisPositions(moves);          // SAN list -> one position per ply + the final one (a mated or drawn one carries its own evaluation)
const evals = await evaluateEach(positions);          // yours: { cp } or { mate } from White's view, optionally { best: 'Nf3' }
const out = rateGame(moves, evals);                   // or rateMatchRecord(record, evals) to bring the result and each side's time per move
// out.report.moves[i]: { san, color, evalBefore, evalAfter, lossCp, lossPct, label, accuracy, best? }
// out.report.white / .black: { acpl, accuracy, counts, grade 1-5, performanceRating, worst, avgMoveMs? }
```

Labels (by winning-chance points a move gave up): best (the engine's move, or up to 0.3), excellent (2), good (5), inaccuracy (10), mistake (20), blunder (more). Accuracy and the win-chance curve are Lichess's formulas; the grade scale is the same 1 to 5 the server's PlayerGrader uses. `performanceRating` is a rough, uncalibrated estimate from average centipawn loss: fine for comparing players, not a real Elo.

## Notes

- A chess.js "null move" (`--`, or `null`) is not a chess move and is refused. (chess.js accepts it and passes the turn.)
- `vectors/chess.json` (`@beta-gamer/chess/vectors`) are frozen results of this package, for other implementations to replay.
