# @beta-gamer/tictactoe

Pure tic-tac-toe rules for beta-gamer, used by the server and by apps. It works like chess.js: the client asks the package which moves are legal, shows a move instantly, and the server re-checks it with the same code. If the server disagrees, the client snaps back to the server's state.

No sockets, timers, randomness or I/O. State is plain JSON.

## Install

```sh
npm install @beta-gamer/tictactoe
```

## Use

```ts
import { initialState, legalMoves, applyMove, status } from '@beta-gamer/tictactoe';

let state = initialState();                 // { board: [null x 9], turn: 'X' }
legalMoves(state);                          // [{ cell: 0 }, ... { cell: 8 }]  (for highlighting)

const result = applyMove(state, { cell: 4 });
if (result.ok) state = result.state;        // new state; the input is never mutated
else console.log(result.reason);            // 'game_over' | 'bad_cell' | 'occupied'

status(state);                              // { over: false } or { over: true, winner, reason, winningLine }
```

There is also a chess.js-style class:

```ts
import { TicTacToe } from '@beta-gamer/tictactoe';
const game = new TicTacToe();
game.move(4);            // or game.move({ cell: 4 })
game.turn();             // 'O'
game.status();           // { over: false }
game.state();            // plain JSON copy, safe to store or send
```

## Formats

- Board: 9 cells, row-major, `index = row * 3 + col`, row 0 at the top. Each cell is `'X'`, `'O'` or `null`.
- Move: `{ cell: number }`, the cell index 0 to 8. In saved game records a move is the bare cell number.
- Status: `{ over: false }` or `{ over: true, winner: 'X' | 'O' | null, reason: 'line' | 'draw', winningLine: number[] | null }`.
- `WINNING_LINES` lists the eight lines. Highlight the `winningLine` from `status()`.

## Match record

`buildMatchRecord(moves)` replays a list of cells from a fresh game and returns the record of the match, the same thing the server sends a tenant in the `game.ended` webhook:

```ts
import { buildMatchRecord } from '@beta-gamer/tictactoe';
import type { TttMatchRecord } from '@beta-gamer/tictactoe';

const out = buildMatchRecord([0, 3, 1, 4, 2]);
if (out.ok) {
  out.record;   // { moves: [0,3,1,4,2], snapshot: { board: [...], turn: 'O' }, rulesVersion: '0.1.0' }
} else {
  out.reason;   // 'occupied' | 'bad_cell' | 'game_over', and out.at is the index of the first bad move
}
```

`moves` are cell indexes in play order (X first). `snapshot` is the final state, so it always agrees with the moves.

## Rules

- Two players, X and O, take turns marking an empty cell of a 3x3 board. X moves first.
- The first player to mark three cells in a row, column or diagonal wins.
- If all nine cells are marked and nobody has a line, the game is a draw.
- No moves are accepted after the game is over.

## Versions

`RULES_VERSION` equals the package version. Which moves are legal or what a result is only changes in a major version. Servers send `rulesVersion` in `game:started` and `game:reconnected`; if the server's major version is newer than your package's, stop predicting locally and follow the server.

## Test vectors

`@beta-gamer/tictactoe/vectors` is a JSON file of `{ name, state, move, expect }` cases. Run it through your own `applyMove` call in your app's tests to prove the client and server agree.
