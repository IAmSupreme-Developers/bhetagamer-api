# Tic-tac-toe web client

Two pages, built on `@beta-gamer/tictactoe` (rules) and the existing `/tictactoe` Socket.IO namespace (server).

| Route | What it is |
| --- | --- |
| `/games/tictactoe` | Practice vs the computer or a friend on one device (no server), plus a box to open a live game from a session token. |
| `/api/mockHostedServer/session` | Dev stand-in for a tenant backend: mints a matchmaking session token with no API key. `POST` returns JSON incl. `redirectUrl`; `GET` redirects straight to the game page. Off in production unless `MOCK_HOSTED_SERVER=true`. The home page's "Find a match" button uses it. |
| `/games/tictactoe/<token>` | The live game for one player token from `POST /v1/sessions` or `/v1/sessions/join`. `?room=<roomId>` is needed only for spectator tokens. |

## What the token decides

The page reads the token's claims for routing only. The signature is checked by the server at the socket handshake.

| Token | The page does |
| --- | --- |
| `matchmaking`, `bot` | `matchmaking:join` (the server pairs a human or a bot) |
| `private`, first on the roster | `hosted:create`, shows the room code |
| `private`, anyone else | `private:join` with the code; retries while the host's room does not exist yet |
| `hosted` | connects and waits for `game:started` (the tenant's backend forms the match over REST) |
| spectator | `game:spectate` for `?room=` |

Before any of these, a player first sends `game:reconnect`. A reload or a dropped connection in the middle of a match gets the seat back; a fresh visit gets `game:reconnect:failed` and continues as above.

## How a move works

1. Click. `applyMove` from the package checks it; if it is illegal nothing is sent.
2. The mark is drawn at once and `game:move { roomId, position, playerId }` is sent. Only that: no board, no result.
3. `game:move:made` settles the board. `error`, a 5 s silence or a disconnect rolls the board back to the last server state.
4. A snapshot with fewer marks than the client already holds is ignored (stale).
5. `rulesVersion` from `game:started` / `game:reconnected`: if its major is newer than the package's, the page stops predicting and only forwards clicks.

## Layout

- `_lib/machine.ts`: the pure reducer (all state and rules of the UI).
- `_lib/session.ts`: owns the socket, the entry logic, timers. The socket is injected.
- `_lib/token.ts`, `_lib/ai.ts`, `_lib/socket.ts`, `_lib/useSession.ts`.
- `_components/`: `GameView` (pure, renders from a state), `Board`, `Practice`, `TokenForm`, `Home`, `styles.ts`.
- Tests: `test/tictactoe-client-*.test.ts` (`pnpm test` picks them up).

## Notes

- Styles are an inline `<style>` on purpose: `postcss.config.mjs` loads `@tailwindcss/postcss`, which is not in `package.json`, so the first imported CSS file would break `next build`.
- Session tokens live 5 minutes and are checked at connect. A match in progress is not affected, but a player who reconnects after expiry gets "link expired" and needs a fresh token from their backend (`POST /v1/sessions/:id/token`). The page cannot fetch one itself (it needs the API key).
- Set `NEXT_PUBLIC_BETA_GAMER_SOCKET_URL` only if the pages are served from a different origin than the game server.
