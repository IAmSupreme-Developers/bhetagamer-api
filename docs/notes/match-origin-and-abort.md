# Match origin on `match.started`, and aborting a running match

Done for **tictactoe** on 27 Dec 2026. The other games get the same treatment later; this file is what was found and
decided, so each game can be moved the same way.

## Why

A tenant (Katika) can only know about matches it created through its own REST calls. A player can also start a match
without it: the `hosted:submit_group` / `hosted:start_match` socket events let any connected player name other free
players into a match. The tenant needs to (1) see that such a match exists and who was involved, and (2) stop it with a
reason. Kept on purpose: the socket events stay (documented as risky); the tenant reacts instead.

## What was verified by running it (tictactoe)

- `match.started` fires for the public queue, the REST ticket path and the socket pool path.
- The group ids in `match.started.groups[]` are the ids the tenant was given: for REST tickets, the group id **is** the ticket id.
- `dispatchWebhook` fills the standard envelope (`sessionId`, `game`, `mode`, `matchType`, `players`) from ONE session
  record, the one passed as `sessionId`. In a hosted match every player has their own session with one player, so
  `data.players` lists only that one player. **Read `groups[]` for the full roster, not `players`.**
- `dispatchWebhook` sends nothing when the session's `mode` is not `live`.
- Ending a running room from outside (`endGame` + `safeMarkSessionEnded(..., 'cancelled')`) gives `game.ended` with
  `result.reason: 'cancelled'`, frees the players, and makes later moves fail with "Game is not in progress". It tells the
  players **nothing** on its own, so the abort hook must emit `game:over` itself.
- `hosted` session type (`matchType: 'hosted'`, what Katika creates) behaves the same as `private` in all of this.
- A paused room (a player dropped) can be aborted.

## What was built

1. `match.started` now also carries (additive):
   - `origin`: `queue` | `hosted_rest` | `hosted_socket` | `hosted` (a game that does not say which hosted path).
   - `initiatedBy: { playerId, sessionId }`: only for `hosted_socket`, the player whose socket sent `hosted:start_match`.
     Absent for REST (the API key already says who) and for the queue.
   Plumbing: `MatchStartInfo` (`gaas/types.ts`) -> `startMatch(..., info)` / `finishMatch` in `GroupMatchmakerV2` ->
   `onMatchFound(game, groups, config, info)` -> `createGameRoom({ matchInfo })` -> webhook.
2. `POST /v1/rooms/:roomId/abort` (API key), body `{ reason?: string }` (trimmed, at most 200 characters, default `unspecified`).
   - 404: unknown room, another tenant's room, or a room with no session (same answer, so ids cannot be probed).
   - 409: the room is not `playing`/`paused`. 400: the game has not registered an abort hook.
   - 200: `{ status: 'aborted', roomId, game, reason }`.
3. A game opts in with `registerAbortHook(GAME, (roomId, { reason }) => ...)` from `games/shared/abort.ts`, in its own
   socket handler. Tictactoe's hook: clear the AFK timer, `endGame`, emit `game:over { reason: 'cancelled', abortReason }`
   to the room, `safeMarkSessionEnded(..., 'cancelled', { abortReason, abortedBy: 'tenant' })`.
4. What the tenant receives: `game.ended` with `result.reason: 'cancelled'` and `result.finalState: { abortReason, abortedBy: 'tenant' }`.
   (`match.cancelled` was not reused: it means "a pending session never started" and its route refuses active sessions.)

Tests: `test/room-abort.test.ts` (9 tests, mutation-checked: dropping `origin`, dropping the tell-the-players emit,
dropping the tenant check and dropping `initiatedBy` each fail the tests).

## To do per other game (not done)

- Pass `info` from the game's `onMatchFound` into `createGameRoom({ matchInfo })`, and pass `{ origin: 'hosted_rest' }` /
  `{ origin: 'hosted_socket', initiatedBy }` from its two hosted paths. Until then those games send no `origin`.
- Register an abort hook. Check what the game owns that must be stopped: archery has one timer per room, pool and
  fight-arena run realtime loops, chess has a clock, ludo/chkobe have more than two players. Do not copy the tictactoe
  hook blindly. **Ludo is owned by another developer: do not touch it.**
- Add the game to the abort route's expectations (the route is generic; a game with no hook answers 400).
- Clients: `game:over` now can carry `reason: 'cancelled'` and `abortReason`. A client that shows text per reason needs a
  line for it. The katika app hook (`hooks/useTictactoeGame.ts`) stores `reason` as is.

## Not verified / known

- Katika's side (treating an unknown `groupId` as foreign, calling abort, settling a `cancelled` result) does not exist yet.
- A webhook is fire-and-forget on this side. A tenant should also re-check at match end.
- The abort hook is registered when the game's handlers are initialised; a route running where they are not (a separate
  process) would answer 400. The registry sits on `globalThis` for the single-process custom server.
