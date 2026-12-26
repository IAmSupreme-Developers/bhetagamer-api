# Archery web client

Test client for `@beta-gamer/archery` and the `/archery` Socket.IO namespace. Same structure as the other games.

| Route | What it is |
| --- | --- |
| `/games/archery` | Home: "Find a match" (mock hosted server), "Practice vs bot", and a box for a session token. |
| `/games/archery/practice` | A whole match against a bot, in the browser, using the package directly. No server. |
| `/games/archery/<token>` | The live game for a player token from `POST /v1/sessions`. `?room=<roomId>` for spectator tokens. |

`/api/mockHostedServer/session` accepts `game=archery` (added).

## How to play

1. The next shooter presses **I'm ready** (the button counts down the minimum pause; if you wait too long aiming starts anyway).
2. Pick a **bow** and an **arrow** from the racks. Their positions change every end, and the pick is cleared every end.
3. **Tap or drag on the target** to point the bow. The arrow falls and the wind pushes it, so aim off the face. The blue dashed ring is the still-air landing mark (untick to turn the help off).
4. **Hold the draw button** (or Space), watch the red cross wobble (this is the public hand sway), and **release**. A longer hold gives more draw (full at 1.5 s) and tires the arm after 2 s.
5. Both archers see the same flight, drawn from the path the server sends.

## What the client sends and trusts

- Sends `archery:ready {roomId, playerId}` and `archery:shoot {roomId, playerId, bowId, arrowId, yawDeg, pitchDeg, draw, holdMs}`. Inputs only.
- Receives `game:started`, one `archery:update {events, state, rules, totals, status}` per action, and `game:over`. It never predicts a result; the whole match state comes from the server.
- The wind arrow is drawn at about 10 px per m/s and the numbers are shown, so a breeze looks like a breeze.

## Layout

- `_lib/machine.ts`: the pure reducer. `session.ts`: the socket. `practice.ts`: the local match. `geometry.ts`: drawing maths. `controller.ts`: what both provide to the page.
- `_components/`: `GameView` (pure), `Range` (target face, side view, wind, racks, draw), `Home`, `PlayOnline`, `TokenForm`, `styles.ts`.
- Tests: `test/archery-client.test.ts`.

## Notes

- Not yet run against the real server (no socket.io in the workspace the client was built in). It was run in a headless browser in practice mode, and the session was tested over a fake socket.
- The still-air mark and the target-point aiming are test conveniences; a production client may show nothing of the sort.
