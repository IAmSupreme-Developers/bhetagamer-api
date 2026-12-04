# @beta-gamer/connect4

Pure Connect 4 rules for beta-gamer. It works like chess.js: the client asks the package which moves are legal, shows a move instantly, and the server re-checks it with the same code. If the server disagrees, the client snaps back to the server's state.

It is framework-free: plain TypeScript, no dependencies, no sockets, timers, randomness or I/O. State is plain JSON. It runs the same in a browser, Node, React, Vue, Angular, Svelte, React Native, Electron and edge workers. Native apps and other languages can't import it, but they can port it and prove the port with the shared test vectors (see "Native apps and other languages").

## Install

```sh
npm install @beta-gamer/connect4
```

Or drop it into a page with no build step (global `BetaGamerConnect4`):

```html
<script src="https://unpkg.com/@beta-gamer/connect4"></script>
<script>
  const { initialState, applyMove, status } = BetaGamerConnect4;
</script>
```

## Use

```ts
import { initialState, legalColumns, applyMove, status } from '@beta-gamer/connect4';

let state = initialState();                  // 6 rows x 7 columns, win length 4, red to move
legalColumns(state);                         // [0, 1, 2, 3, 4, 5, 6]  (for highlighting)

const result = applyMove(state, { column: 3 });
if (result.ok) {
  state = result.state;                      // a new state; the input is never mutated
  result.events[0];                          // { type: 'dropped', disc: 'red', column: 3, row: 5, index: 38 }
} else {
  console.log(result.reason);                // 'game_over' | 'bad_column' | 'column_full'
}

status(state);                               // { over: false } or { over: true, winner, reason, winningCells }
```

Other board sizes: `initialState({ rows: 5, cols: 5, winLength: 4 })`.

There is also a chess.js-style class:

```ts
import { Connect4 } from '@beta-gamer/connect4';

const game = new Connect4();                 // or new Connect4({ rows: 5, cols: 5 }) or new Connect4(savedState)
game.move(3);                                // or game.move({ column: 3 })
game.turn();                                 // 'yellow'
game.columns();                              // columns that can still take a disc
game.status();                               // { over: false }
game.state();                                // plain JSON copy, safe to store or send
```

## In your framework

The package only holds rules, so every framework uses it the same way: keep the `state` object wherever your framework keeps state, call `applyMove` to get the next one, and draw the board from `state.board`.

**React** (a reducer; `sync` is the snap-back when the server disagrees):

```tsx
import { useReducer } from 'react';
import { initialState, applyMove, status, legalColumns, type C4State } from '@beta-gamer/connect4';

type Action = { type: 'drop'; column: number } | { type: 'sync'; state: C4State };

function reducer(state: C4State, action: Action): C4State {
  if (action.type === 'sync') return action.state;
  const result = applyMove(state, { column: action.column });
  return result.ok ? result.state : state;
}

export function useConnect4() {
  const [state, dispatch] = useReducer(reducer, undefined, () => initialState());
  return {
    state,
    status: status(state),
    playable: legalColumns(state),
    drop: (column: number) => dispatch({ type: 'drop', column }),
    sync: (server: C4State) => dispatch({ type: 'sync', state: server }),
  };
}
```

**Node / Express** (the server re-checks every move with the same code):

```ts
import express from 'express';
import { applyMove, status, type C4State } from '@beta-gamer/connect4';

const games = new Map<string, C4State>();   // your own storage; state is plain JSON

app.post('/games/:id/move', express.json(), (req, res) => {
  const state = games.get(req.params.id);
  if (!state) return res.status(404).end();
  const result = applyMove(state, req.body);   // the body is untrusted: bad input is rejected with a reason, never thrown
  if (!result.ok) return res.status(400).json({ error: result.reason });
  games.set(req.params.id, result.state);
  res.json({ state: result.state, status: status(result.state), dropped: result.events[0] });
});
```

**Angular** (a service holding a signal):

```ts
import { Injectable, signal } from '@angular/core';
import { initialState, applyMove, type C4State } from '@beta-gamer/connect4';

@Injectable({ providedIn: 'root' })
export class Connect4Service {
  readonly state = signal<C4State>(initialState());
  drop(column: number): boolean {
    const result = applyMove(this.state(), { column });
    if (result.ok) this.state.set(result.state);
    return result.ok;
  }
}
```

**Vue, Svelte, Solid and others**: put `state` in a `ref`, store or signal and replace it with `result.state` after each accepted move.

**Instant moves with snap-back** (any framework):

- Highlight with `legalColumns(state)` and, on a tap, apply the move locally with `applyMove` and show it at once.
- Send `{ column }` to the server. The server runs the same `applyMove` on its own state.
- If the server answers with an error or a different state, replace your state with the server's.

## Native apps and other languages

A Swift, Kotlin or any other app can't import an npm package, but the logic is small. Port it, then run the shared vectors through your port. If they all pass, your client and the server agree. What to port:

- State is `{ rows, cols, winLength, board, turn }` as JSON. `board` has `rows * cols` entries, each `"red"`, `"yellow"` or `null`.
- Validation order for a move: game over first, then a column that is not an integer from 0 to `cols - 1` (`bad_column`), then a full column (`column_full`).
- The disc lands on the lowest empty cell of the column (scan from the bottom row up). It is red's move first and the turn then alternates.
- Winner scan order (it decides which `winningCells` are reported when there are several or longer lines): rows top to bottom and left to right, then columns, then down-right diagonals, then down-left diagonals. In each, the first window of `winLength` equal discs wins. If nothing wins and the board is full it is a draw.
- The vectors file is language-neutral JSON (see below).

## Formats

- Board: `rows * cols` cells, row-major, `index = row * cols + col`, row 0 at the top. Each cell is `'red'`, `'yellow'` or `null`. Standard size is 6 rows by 7 columns, so `index = row * 7 + col`.
- Move: `{ column: number }`, the column 0 to `cols - 1`. It matches the server's `game:move` field. `game.move(3)` on the class accepts a bare number.
- Event: `{ type: 'dropped', disc, column, row, index }` where `index` is where the disc landed.
- Status: `{ over: false }` or `{ over: true, winner: 'red' | 'yellow' | null, reason: 'line' | 'draw', winningCells: number[] | null }`. Highlight the `winningCells` from `status()`.
- Rejections: `'game_over'`, `'bad_column'`, `'column_full'`.

Helpers for drawing: `cellIndex(row, col, cols)`, `cellRowCol(index, cols)`, `landingRow(state, column)` (where a disc would land, for drop animations; `-1` when full), `mirrorColumn(column, cols)` and `mirrorIndex(index, cols)` (left-right mirror for a left-handed layout).

## Rules

- Two players, red and yellow, take turns dropping a disc into a column of the board. Red moves first.
- A disc falls to the lowest empty cell of its column.
- The standard board is 6 rows by 7 columns, and a player needs 4 discs in a row, column or diagonal to win.
- Other sizes are allowed: rows and columns from 1 to 20, and a win length of at least 2 that is no longer than the larger of rows and columns.
- If the board is full and nobody has a line, the game is a draw.
- A full column cannot be chosen, and no moves are accepted after the game is over.
- When a line is longer than the win length, or a move makes several lines, the reported winningCells are the first line found when scanning rows, then columns, then down-right diagonals, then down-left diagonals.

## Versions

`RULES_VERSION` equals the package version. Which moves are legal or what a result is only changes in a major version. Servers send `rulesVersion` in `game:started` and `game:reconnected`; if the server's major version is newer than your package's, stop predicting locally and follow the server.

## Test vectors

`@beta-gamer/connect4/vectors` is a JSON file of `{ name, state, move, expect }` cases, where `expect` is `{ ok: true, state, status, landing }` or `{ ok: false, reason }`. Run it through your own `applyMove` call in your app's tests, or through your port in another language, to prove the client and server agree.
