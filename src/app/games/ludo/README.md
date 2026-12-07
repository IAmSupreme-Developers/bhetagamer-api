# Ludo test pages

`/games/ludo` and `/games/ludo/<token>`: a way to play and test Ludo in a browser, built on `@beta-gamer/ludo`.
These pages are for development and for the integration guide; they are not the production client.

## Routes

| Route | What it is |
| --- | --- |
| `/games/ludo` | Home: **Play online** (find a match, or a two-player test), **Practice** (vs the computer, no server), and a box to paste a session token. |
| `/games/ludo/<token>` | A live game on the real Ludo server handlers. The token's claims decide what the page does: queue, host or join a private room, wait for a hosted match, or (spectator token) watch `?room=<roomId>`. |

## Try it

1. **Practice (no server):** open `/games/ludo`, pick 2 to 4 players, Start practice. You are red; the computer plays the rest. Every rule is the package's.
2. **Live, two players:** open `/games/ludo`, click **Two-player test**, then open both links (each in its own tab). Both tabs join the matchmaking queue; the game starts about 10 seconds after the second one joins (Ludo's lobby wait). Roll in whichever tab has the turn.
3. **Live, solo tab:** **Find a match** puts one player in the queue; it needs a second player to start (use step 2, or another tab).
4. **Private room:** a private session needs **4** players (the room starts when it is full). Open four tabs with `matchType: private` tokens, or use the API.

The dev mock route `/api/mockHostedServer/session` mints the tokens (no API key, off in production unless `MOCK_HOSTED_SERVER=true`). It must list `ludo` in its `GAME_PAGES`.

## Turns time out after 15 seconds

The server removes a player who does not roll or move in time and the other player wins (reason `afk_timeout`). The default is **15 seconds per turn**, with a warning banner at about 11 s. That is easy to hit when you switch between two windows by hand, and the page now says so when it happens ("You won: the other player ran out of time" / "You lost: you did not move in time").

This used to remove a player far too early when rolls kept auto-passing (every non-6 with all tokens in base). That was a server bug in `ludo:roll`: the clock was never restarted for the next player. It is fixed; you can confirm in the server console, which should print `[AFK] RESET` and then `[AFK] room=… player=<the next player> … timeout=15s` after every auto-passed roll.

To test comfortably, let the dev mock route pass a longer limit. The page already sends `afkConfig: { timeoutMs: 120000, warnMs: 90000 }`; the route just has to forward it. In `src/app/api/mockHostedServer/session/route.ts`:

```ts
// 1) the input type:
type Input = { game?: unknown; matchType?: unknown; displayName?: unknown; afkConfig?: unknown };

// 2) just before createSession(...):
const raw = input.afkConfig as { timeoutMs?: unknown; warnMs?: unknown } | undefined;
const afkConfig =
  raw && Number.isFinite(raw.timeoutMs) && Number.isFinite(raw.warnMs) && Number(raw.warnMs) < Number(raw.timeoutMs)
    ? { timeoutMs: Math.min(Number(raw.timeoutMs), 600_000), warnMs: Number(raw.warnMs) }
    : undefined;

// 3) the call: add two arguments after the 'test' in-memory flag
const { session, tokens } = await createSession(getOwnerTenant(), game, [{ id: playerId, displayName }], 'test', matchType, 'test', undefined, afkConfig);
```

Without this patch everything still works; you just have 15 seconds per turn.

## What to look at while testing

- **Rules check** (the panel under the board). The page replays every server roll and move through the package and compares the result with what the server sent. "N agree, 0 mismatch" means the shared rules and the server are in step. A mismatch opens the panel and describes it.
- **Optimistic move.** Clicking a token draws the move at once and sends it. If the server refuses or does not answer within 5 seconds, the board snaps back and says why.
- **Local checks.** A token that cannot move with the current die is never sent; you are told why. A roll out of turn is never sent.
- **AFK.** Do nothing on your turn: a countdown appears, then you are removed (this exercises the server's forfeit path). The other player sees who was removed.
- **Reconnect.** Reload a tab mid-game: it asks for its seat back and the match returns. Closing a tab shows the other player as offline.

## Files

- `_lib/machine.ts`: the whole client state as a pure reducer (optimistic move, snap back, package-vs-server checks).
- `_lib/session.ts`: owns the socket (injected, so it is tested with a fake one). `_lib/useSession.ts` and `_lib/socket.ts` are the thin React and socket.io glue.
- `_lib/practice.ts`: the local game and the computer opponent.
- `_lib/board.ts`: board geometry from the package's own numbering (`cellFor`, `ringCell`). A client with its own art replaces this and `_components/Board.tsx` only.
- `_lib/view.ts`: the words on the page. `_lib/token.ts`: reads token claims for routing.
- `_components/`: React components. Styles are a string in `styles.ts` (this repo's PostCSS setup rules out a `.css` file).

## Tests (`test/ludo-client-*.test.ts`)

Run with `tsx --test test/ludo-client-*.test.ts`. The session tests play whole games between two sessions against an in-memory server built from the real `actions.ts` / `dice.ts`; the render tests use `react-dom/server` like the tictactoe ones.

## Known limits

- No Resign button: the shared resign handler does not remove the player from Ludo's own game state, so it would leave the turn order stuck. Use AFK to test forfeits.
- `socket.ts` and `useSession.ts` (the real socket.io and React hook) are covered only by typecheck, not by a test.
- Spectating needs the room id: `/games/ludo/<spectator-token>?room=<roomId>` (from `GET /v1/rooms`).
