# Connect 4 client (`/games/connect4`)

A web client for Connect 4, and the first screen to use `@beta-gamer/connect4` on the browser side. Its job is twofold: be a clean game page, and show that the shared package really does remove the "client and server each re-implement the rules" problem.

```
/games/connect4                  Landing page: Play online · Practice · "Open with a session token"
/games/connect4/practice         Local game vs the computer (3 levels) or a friend. No server.
/games/connect4/<token>[?room=]  Live game for a player/spectator session token (POST /v1/sessions)
```

For local testing, **Play online** asks `/api/mockHostedServer/session` (dev only) for a matchmaking token and opens it. "Play again" appears on the result card only for those mock sessions (player id starts with `mock_`).

## How the package is used

The client contains **no Connect 4 rules**. Everything below is a call into `@beta-gamer/connect4`:

| Need | Package call | Where |
|---|---|---|
| Which columns can be clicked | `legalColumns` | `machine.playableColumns` |
| Draw my disc instantly, and where it lands | `applyMove` (`events[0].index`) | `machine.attemptMove` |
| Refuse a full / invalid column without a round trip | `applyMove` → `{ ok:false, reason }` | `machine.attemptMove`, `practice` |
| Winning line before the server's `game:over` | `status` → `winningCells` | `machine.localStatus`, `GameView` |
| Is this a board the package can model | `isC4State` | `machine.canPredict` |
| Rules compatibility with the server | `RULES_VERSION` (major compare) | `machine.compareRules` |
| Left-handed layout | `mirrorColumn` | `Board` |
| The computer opponent | `legalColumns`, `applyMove`, `status` | `_lib/ai.ts` |

If the server announces a newer rules **major** than the page's package, prediction switches off: every column is offered, nothing is drawn until the server answers, and a banner says so.

## Move flow (live)

```
click column ─► machine.attemptMove (package applyMove)
                 ├─ refused  → message, nothing sent
                 └─ allowed  → disc drawn now (pending) ─► emit game:move { roomId, column, playerId }
server game:move:made  ─► confirmed board replaces the drawn one (same disc keeps its animation)
server error / 5 s silence / disconnect ─► snap back to the last confirmed board
snapshot with fewer discs than we hold ─► ignored (stale)
```

The server stays the authority; the client only decides what to draw and what to forward.

## Layout of the code

```
_lib/token.ts       decode token claims (routing only; the socket handshake verifies the signature)
_lib/machine.ts     pure reducer: ClientState + actions → ClientState. No socket, React, clock or randomness.
_lib/session.ts     owns the socket: entry per token type, reconnect, timeouts. Socket injected (fake in tests).
_lib/socket.ts      the real socket.io connection to namespace /connect4
_lib/useSession.ts  React subscription (useSyncExternalStore)
_lib/ai.ts          computer opponent (negamax + alpha-beta; easy 2 plies with blunders, medium 4, hard 6)
_lib/practice.ts    pure reducer for practice games (history for undo, drop animation hints)
_components/        Board (SVG), GameView (live screens), Practice, Home, Shell, styles
```

Wire format differences from the tictactoe client (so nobody copies the wrong thing): moves are `{ roomId, column, playerId }`; the server's seat colour arrives as `color` (`red`/`yellow`); game-over reasons are free text (`'Four in a row!'`, `'Board full - Draw'`, `afk_timeout`, `disconnect`, `resignation`) and are normalised in `machine.normalizeReason`; `winningCells` arrives only in `game:over`; AFK events are `connect4:afk_warning[_cleared]`.

## The board

One SVG (100 units per cell). Discs are drawn **behind** the blue frame, which is a single path with a round hole per cell, so a falling disc is seen through the holes like the real toy. The strip above the frame holds the hovering "ghost" disc. Each new drop gets a sequence number so exactly that disc animates once; snapshots on connect/reconnect never animate. Falls last longer from higher up, then bounce. `prefers-reduced-motion` turns all of it off.

Controls: mouse/touch on a column; **← →** (and Home/End) move between columns, **Enter/Space** drops, **1–9** drops straight into a column. Columns are real buttons with labels ("Column 3, full"), `aria-disabled` when closed, and a live region announces the last move. "Mirror layout" flips the board left to right (remembered on the device); a click always sends the board's own column number.

Styles are an inline `<style>` string (`styles.ts`), not a `.css` file, for the same reason as the tictactoe client: `postcss.config.mjs` loads `@tailwindcss/postcss`, which is not in `package.json`.

## Tests

```
pnpm tsx --test test/connect4-client-*.test.ts
```

- `token`, `machine`, `session` (fake socket), `practice`, `ai`, `render` (`react-dom/server`).
- `parity`: plays 400 random games with two client state machines against the server's real `playMove` and asserts, on every move, that client and server agree on legality, the board, the landing cell and the winning cells.

The suite was also checked by deliberately breaking the client in 12 ways (wrong landing cell, ignoring the package for clickable columns, sending full columns, wrong wire field, broken mirror, ...); every one is caught.

## Not covered

- A real Socket.IO connection and a real `next build`/`next dev`: the tests use a fake socket and `react-dom/server`.
- Sound, haptics, and a colour-blind pattern mode (discs differ by colour only, plus the player cards and turn line name the colour).
- Rematch in production (there is no rematch endpoint); the result card tells the player to return to the app.
