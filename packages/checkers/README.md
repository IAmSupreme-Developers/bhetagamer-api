# @beta-gamer/checkers

Pure American checkers rules for beta-gamer. It works like chess.js: the client asks the package which moves are legal, shows a move instantly, and the server re-checks it with the same code. If the server disagrees, the client snaps back to the server's state.

It is framework-free: plain TypeScript, no dependencies, no sockets, timers, randomness or I/O. State is plain JSON. It runs the same in a browser, Node, React, Vue, Angular, Svelte, React Native, Electron and edge workers. Native apps and other languages can't import it, but they can port it and prove the port with the shared test vectors (see "Native apps and other languages").

## Install

```sh
npm install @beta-gamer/checkers
```

Or drop it into a page with no build step (global `BetaGamerCheckers`):

```html
<script src="https://unpkg.com/@beta-gamer/checkers"></script>
<script>
  const { initialState, legalMoves, applyMove, status } = BetaGamerCheckers;
</script>
```

## Use

```ts
import { initialState, legalMoves, applyMove, status } from '@beta-gamer/checkers';

let state = initialState();                  // red (bottom) to move, 12 men each
legalMoves(state);                           // every legal move, forced captures already applied
legalMoves(state, 42);                       // only the moves of the piece on square 42 (for highlighting)

const move = legalMoves(state)[0];           // { from: 40, path: [33], captures: [] }
const result = applyMove(state, move);
if (result.ok) {
  state = result.state;                      // a new state; the input is never mutated
  result.events;                             // [{ type: 'moved', player: 'red', from: 40, to: 33, path: [33] }]
} else {
  console.log(result.reason);                // 'game_over' | 'illegal_move'
}

status(state);                               // { over: false } or { over: true, winner, reason }
```

There is also a chess.js-style class:

```ts
import { Checkers } from '@beta-gamer/checkers';

const game = new Checkers();                 // or new Checkers(savedState)
game.moves(42);                              // legal moves of the piece on square 42
game.move({ from: 42, path: [35], captures: [] });
game.turn();                                 // 'black'
game.status();                               // { over: false }
game.state();                                // plain JSON copy, safe to store or send
```

## Tap to move

A player taps a piece, you highlight where it can go, and they tap a destination:

```ts
const options = legalMoves(state, selected);                          // moves of the selected piece
const targets = options.map((m) => m.path[m.path.length - 1]);        // squares to highlight

const chosen = options.filter((m) => m.path[m.path.length - 1] === tapped);
// Usually exactly one. Two or more means different routes end on the same square:
// show the routes (m.path) and let the player pick.
```

A capture chain is one move, so the player taps the final square. `m.captures` lists what it takes.

## In your framework

The package only holds rules, so every framework uses it the same way: keep the `state` object wherever your framework keeps state, call `applyMove` to get the next one, and draw the board from `state.board`.

**React** (a reducer; `sync` is the snap-back when the server disagrees):

```tsx
import { useReducer } from 'react';
import { initialState, applyMove, status, legalMoves, type CkMove, type CkState } from '@beta-gamer/checkers';

type Action = { type: 'play'; move: CkMove } | { type: 'sync'; state: CkState };

function reducer(state: CkState, action: Action): CkState {
  if (action.type === 'sync') return action.state;
  const result = applyMove(state, action.move);
  return result.ok ? result.state : state;
}

export function useCheckers() {
  const [state, dispatch] = useReducer(reducer, undefined, () => initialState());
  return {
    state,
    status: status(state),
    movesFrom: (square: number) => legalMoves(state, square),
    play: (move: CkMove) => dispatch({ type: 'play', move }),
    sync: (server: CkState) => dispatch({ type: 'sync', state: server }),
  };
}
```

**Node / Express** (the server re-checks every move with the same code, and understands older apps too):

```ts
import express from 'express';
import { applyMove, findLegacyMove, status, type CkState } from '@beta-gamer/checkers';

const games = new Map<string, CkState>();   // your own storage; state is plain JSON

app.post('/games/:id/move', express.json(), (req, res) => {
  const state = games.get(req.params.id);
  if (!state) return res.status(404).end();
  // New apps send { from, path, captures }; older apps send { from, to, captures? }.
  const found = Array.isArray(req.body?.path) ? { ok: true as const, move: req.body } : findLegacyMove(state, req.body);
  if (!found.ok) return res.status(400).json({ error: found.reason });
  const result = applyMove(state, found.move);   // the body is untrusted: bad input is rejected with a reason, never thrown
  if (!result.ok) return res.status(400).json({ error: result.reason });
  games.set(req.params.id, result.state);
  res.json({ state: result.state, status: status(result.state), events: result.events });
});
```

**Angular** (a service holding a signal):

```ts
import { Injectable, signal } from '@angular/core';
import { initialState, applyMove, type CkMove, type CkState } from '@beta-gamer/checkers';

@Injectable({ providedIn: 'root' })
export class CheckersService {
  readonly state = signal<CkState>(initialState());
  play(move: CkMove): boolean {
    const result = applyMove(this.state(), move);
    if (result.ok) this.state.set(result.state);
    return result.ok;
  }
}
```

**Vue, Svelte, Solid and others**: put `state` in a `ref`, store or signal and replace it with `result.state` after each accepted move.

**Instant moves with snap-back** (any framework):

- Highlight with `legalMoves(state, from)` and, on a tap, apply the move locally with `applyMove` and show it at once.
- Send the move to the server. The server runs the same `applyMove` on its own state.
- If the server answers with an error or a different state, replace your state with the server's.

## Native apps and other languages

A Swift, Kotlin or any other app can't import an npm package, but the logic is small. Port it, then run the shared vectors through your port. If they all pass, your client and the server agree. What to port:

- State is `{ board, turn, halfmoveClock }` as JSON. `board` has 64 entries, each `null` or `{ "player": "red" | "black", "type": "man" | "king" }`. Index is `row * 8 + col` and row 0 is the top. Pieces are on dark squares only (row + col odd).
- Step directions as (row, col), in this order: red men `(-1,-1)`, `(-1,+1)`; black men `(+1,-1)`, `(+1,+1)`; kings `(-1,-1)`, `(-1,+1)`, `(+1,-1)`, `(+1,+1)`. A man is crowned on row 0 (red) or row 7 (black).
- Chains: depth first from each piece of the side to move. A jump goes over an adjacent opposing piece that is not already captured in this chain, onto the empty square just beyond. The piece's own starting square counts as empty once it has left it. Captured pieces stay on the board until the chain ends. A man that lands on its crowning row ends the chain there. When no further jump exists, the chain is one move: `from`, every landing square in `path`, every jumped square in `captures`, in order.
- If any chain exists for any piece of the side to move, those chains are the only legal moves. Otherwise the legal moves are single steps onto empty squares. Moves are listed by square from 0 to 63, directions in the order above.
- Applying a move: empty `from`, empty every captured square, put the piece on the last landing square (a king if a man reached its crowning row). The turn passes. `halfmoveClock` goes back to 0 after a capture or any man move, otherwise it goes up by 1.
- Result: if the side to move has no legal move it loses (`no_moves`). If it has moves but the other side has no pieces it wins (`no_pieces`). If `halfmoveClock` is 80 or more it is a draw (`no_progress`). Check them in that order.
- Matching a move: compare `from`, `path` and `captures` with the legal moves exactly, in order. A missing `captures` means an empty list. Apply the matched legal move, never the client's fields.

## Formats

- Board: 64 cells, `index = row * 8 + col`, row 0 at the top. Red starts on rows 5 to 7 (indexes 40 to 63) and moves up; black starts on rows 0 to 2 (indexes 0 to 23) and moves down.
- Move: `{ from, path, captures }`. `path` is every square the piece lands on after `from`; `captures` is the jumped squares in order (empty for a quiet move). Two routes to one square are two moves.
- Event: `{ type: 'moved', player, from, to, path }`, then `{ type: 'captured', player, squares }` when something was taken, then `{ type: 'promoted', player, square }` when a man was crowned.
- Status: `{ over: false }` or `{ over: true, winner: 'red' | 'black' | null, reason: 'no_moves' | 'no_pieces' | 'no_progress' }`.
- Rejections: `'game_over'`, `'illegal_move'` (anything that is not exactly one legal move, including a capture list the client invented).
- Older apps: `{ from, to, captures? }`. `toLegacyMove(move)` makes one and `findLegacyMove(state, legacy)` turns one into the legal move it means (two routes that end on the same square and take the same pieces leave the same position, so the first is used). `LEGACY_REASON_TEXT` maps `no_moves`, `no_pieces` and `no_progress` to the old server strings (`No valid moves`, `All pieces captured`, `Move limit reached`).

Helpers for drawing: `cellIndex(row, col)`, `cellRowCol(index)`, `isDarkSquare(index)`, `crowningRow(player)`, and `toView(index, perspective)` / `fromView(viewIndex, perspective)`: red sees the board as it is, black sees it turned half a circle (`63 - index`). Both are their own inverse. Rules never use them; they are only for drawing.

## Rules

- Two players, red and black, take turns. Red plays first from the bottom of the board (rows 5 to 7); black starts at the top (rows 0 to 2).
- The board is 8 by 8 and play is on the dark squares only: the squares where row + column is odd. Each side starts with 12 men.
- A man moves one step diagonally forward onto an empty square. Red moves up the board and black moves down.
- A king moves one step diagonally in any of the four directions. Kings do not fly.
- A capture jumps diagonally over one opposing piece onto the empty square just beyond it. Men capture forward only; kings capture in all four directions.
- Capturing is mandatory: if any piece of the side to move can capture, only capture moves are legal.
- A capture must keep going while the same piece can jump again. The whole chain is one move, and when a chain can go several ways, each route is a different move.
- Captured pieces stay on the board until the chain ends: they block landing squares and cannot be jumped twice.
- A man that reaches the far row becomes a king, and its move ends there.
- A player who has no legal move loses.
- If 80 plies pass with no capture and no man moving, the game is a draw.
- A move names the piece, every square it lands on and every piece it captures. A server never trusts the captures a client sends: it matches the move against the legal moves and applies its own.

## Versions

`RULES_VERSION` equals the package version. Which moves are legal or what a result is only changes in a major version. Servers send `rulesVersion` in `game:started` and `game:reconnected`; if the server's major version is newer than your package's, stop predicting locally and follow the server.

## Test vectors

`@beta-gamer/checkers/vectors` is a JSON file of `{ name, state, move, expect }` cases, where `expect` is `{ ok: true, state, status }` or `{ ok: false, reason }`. Run it through your own `applyMove` call in your app's tests, or through your port in another language, to prove the client and server agree.
