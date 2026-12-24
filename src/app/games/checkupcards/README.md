# Check-up Cards (Chkobe): web client

The web client for the Chkobe card game, built on `@beta-gamer/chkobe`. It follows the same shape as the tic-tac-toe and connect4 clients: a pure reducer, a session controller that owns the socket, and presentational components.

The page is called `checkupcards`; the game is `chkobe` on the server. That is why the token's game, the socket namespace (`/chkobe`) and the package are `chkobe` while the URL is `/games/checkupcards`.

## Routes

| Route | What it is |
| --- | --- |
| `/games/checkupcards` | Landing page: **Play online** (a mock session, for local testing) and **Open with a session token** |
| `/games/checkupcards/<token>` | The live game for one player token from `POST /v1/sessions` |
| `/games/checkupcards/<token>?room=<roomId>` | A spectator token watching that room |

What the page does comes from the token's claims: `matchmaking` and `bot` queue for a match; `private` hosts a room (first player on the roster) or joins it with the room code; `hosted` waits for the organiser to start; a spectator token watches the room in `?room=`.

## Try it locally

1. `pnpm dev`, open `/games/checkupcards`, press **Play online**. That calls `/api/mockHostedServer/session` (which accepts `chkobe` and sends you to the right page) and opens the game.
2. A match needs at least one more player: open the same page in a second tab and press **Play online** there too. The two sessions are matched and the game starts.
3. A private room needs **four** players before it starts (see "Server behaviour the client works around").

## Files

```
page.tsx                    landing page
[token]/page.tsx            reads the token's claims, renders the game or a dead-end message
_lib/token.ts               decodes the token (routing only: the socket handshake is what verifies it)
_lib/machine.ts             the reducer: all the state, no socket, no React, no clock
_lib/session.ts             owns the socket: entry, reconnect, plays and draws, timeouts
_lib/socket.ts, useSession.ts   the socket.io factory and the React hook
_components/GameView.tsx    every screen, drawn from a client state
_components/Cards.tsx       playing cards drawn in CSS and text
_components/Shell.tsx, Home.tsx, PlayOnline.tsx, TokenForm.tsx, CheckupGame.tsx, styles.ts
```

## How a play works

- The server owns everything hidden: the deck, other players' hands, what a draw gives. This client only ever holds the public table (`publicState`) and **its own hand**.
- Clicking a card: `legalPlays` / `applyPlay` from `@beta-gamer/chkobe` check it, the card is drawn on the pile at once, and `chkobe:play` is sent. The server's `chkobe:move` (the table) and `chkobe:hand_update` (my hand) settle it. A server error, or no answer in five seconds, puts the screen back to what the server last confirmed.
- **Drawing is never predicted.** Nobody but the server knows which card comes next, so the screen waits for `chkobe:drew` and `chkobe:hand_update`.
- A **J** asks for a suit: the page shows the four suits before anything is sent.
- **Check!**: when a play would leave one card, a "Call Check!" button appears. Press it before playing, or the server charges a penalty card at your next play (the page warns you).
- The rules used are the ones the server announces in `game:started`. If the server's `rulesVersion` major is newer than the page's package, local prediction is turned off and the server decides alone.

## What the client receives and sends

| Direction | Event | Used for |
| --- | --- | --- |
| to server | `matchmaking:join`, `matchmaking:leave`, `hosted:create`, `private:join`, `game:reconnect`, `game:spectate`, `game:resign` | entering, leaving, resuming, watching, resigning |
| to server | `chkobe:play` `{ roomId, playerId, cardId, declaredSuit?, declareCheck? }` | playing a card |
| to server | `chkobe:draw` `{ roomId, playerId }` | drawing or picking up |
| from server | `game:started` `{ roomId, players, hand, publicState, rules, rulesVersion }` | a match begins (it does not say which player you are: that is the token's `playerId`) |
| from server | `chkobe:move` `{ playerId, cardId, publicState }`, `chkobe:drew` `{ playerId, count, publicState }` | the table after a play or a draw |
| from server | `chkobe:hand_update` `{ hand }` | my own cards, to me alone |
| from server | `chkobe:check_declared`, `chkobe:check_penalty`, `chkobe:player_forfeited`, `chkobe:afk_warning` | feed lines, the AFK countdown, a player leaving |
| from server | `game:over` `{ winner, winners, reason }`, `game:reconnected`, `game:spectate:joined`, `private:created`, `private:player_joined` | the rest |

## Server behaviour the client works around

These were found by reading the server code; the client handles them, but they are worth knowing.

- **A private room starts only when it has four players** (`groupMaxSize * maxGroups`), and nothing starts it earlier, so the waiting room shows "n of 4 players have joined". A two-player private session would wait for ever.
- **No "AFK cleared" event.** The server sends `chkobe:afk_warning` but never a cleared event for this game, so the page clears the countdown on the next play or draw.
- **Resign is only offered in a two-player game.** In a room of three or four, `game:resign` removes the player from the room's list but not from the game, which can leave everyone waiting on a seat that is gone.

## Not included

- **Practice mode** (play a computer or a friend locally). Chkobe has hidden hands and a shuffled deck, so a local game needs a local dealer. The tic-tac-toe and connect4 clients have it because their rules need no secrets.
- **Asking the host to start a private room early** (there is no such event on the server).

## Tests

`test/checkupcards-client-machine.test.ts` (reducer), `-session.test.ts` (the controller with a fake socket), `-render.test.ts` (every screen), `-token.test.ts`. Rules are not tested here: they live in `@beta-gamer/chkobe`.
