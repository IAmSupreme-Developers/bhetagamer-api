# Request: read-only game record API + documented move format

**From:** Katika team  **To:** beta-gamer team  **FYI:** Katika app / UI team
**Date:** 2026-09-20  **Status:** requested, not started

## Why

Katika players can report a finished game (cheating, wrong result, unfair disconnect).
To review one, Katika must be able to see what beta-gamer recorded for that game and
compare it with what the player's phone saved. Today beta-gamer stores the record but
gives tenants no way to read it.

## What exists today (so nobody has to rediscover it)

- Every ended game is saved to `game_records` (`tenant_id, game, session_id, players,
  moves, result, player_grades`) by `persistGameRecord`, called from
  `src/lib/games/shared/session.ts` (`markSessionEnded`) and `src/lib/games/chess/session.ts`.
- Each move in `moves` already carries a **server timestamp**
  (`GameStateManager.ts`: `room.moveHistory.push({ ...moveData, timestamp: Date.now() })`).
- No public route exposes it. `/v1/*` has bots, integrity, matchmaking, rooms, sessions,
  tenants, webhooks. The API docs say full move history is "available via the socket and
  the final `result`, not via webhook".
- `moves` has no single shape: the shape depends on the game, and chess currently stores
  PGN tokens (SAN, e.g. `Nf3`) while the socket exchanges UCI (e.g. `e2f3`).

## What we ask beta-gamer to do

### R1. One read-only endpoint (server to server)

`GET /v1/sessions/{sessionId}/record` — same tenant API-key auth as the other `/v1` calls.

- Works for **any participant's** session id. In a hosted match every player has their own
  session, so all of them must resolve to the same record (the `game.ended` webhook already
  sends `matchId` and every `sessionIds`, so the mapping exists).
- **Tenant-scoped:** a session that belongs to another tenant answers `404`, never its data.
- `404` unknown session · `409` game not ended yet · `200` otherwise.

```json
{
  "sessionId": "…", "matchId": "room_7", "sessionIds": ["…", "…"],
  "game": "chess", "replayVersion": 1,
  "startedAt": "2026-09-20T12:00:00.000Z", "endedAt": "2026-09-20T12:11:32.000Z",
  "players": [{ "id": "10", "displayName": "Ann" }, { "id": "11", "displayName": "Bob" }],
  "moves": [
    { "n": 1, "playerId": "10", "move": "e2e4", "timestamp": 1789000000000 },
    { "n": 2, "playerId": "11", "move": "e7e5", "timestamp": 1789000003112 }
  ],
  "result": { "reason": "checkmate", "duration": 692, "winnerGroupId": "10", "groups": [] }
}
```

`result` is the same object the `game.ended` webhook already sends.

### R2. Document the move format for every game, with a version

- For each of the 8 games, document the exact shape of one move in `moves` **and** in the
  socket move event — they must be the same shape, so an app can save exactly what it
  receives. Chess: pick UCI or SAN for both (the docs already say UCI on the socket).
- Add `replayVersion` (integer). Adding fields keeps the version; changing or removing a
  field bumps it. Apps store the version with the replay so old replays still open.
- Put it in `beta-gamer-api-docs.html` next to each game's "Result fields".

### R3. State what is and is not authoritative

- Turn-based board games: the server validates every move, so `moves` is the truth.
- Pool: the server simulates every shot itself (it never trusted a client-reported outcome, and the old README said
  otherwise). `moves` holds the shot INPUTS (`{ type: 'shot', player, power, rotation, cue?, auto? }`, plus `afk`, `resign`,
  `leave`); `@beta-gamer/pool` `buildMatchRecord` replays them from the rack to the final board, and `verifyMatchRecord`
  checks a record against its own moves. (Anything else where a client reports an outcome still needs the plain
  statement; none is left among the finished games.)

### R4. State how long records are kept

Katika lets players report a game for 14 days, so records should be kept at least 30 days.
Whatever the number, write it in the docs.

## Out of scope (on purpose)

- **Engine / outside-help detection.** beta-gamer is a platform: tenants may run bots,
  bot-vs-bot, or anything else. Fair-play rules for outside help belong to each tenant.
  Nothing here should block or flag that.
- Server-side replay UI, live spectating, or any change to the game engines.

## Who does what

| Team | Work |
|---|---|
| beta-gamer | R1 to R4 above |
| Katika app / UI | While a game is played, save the move events received over the socket (in the documented shape, with `replayVersion`) on the device. After the match the player can step back / forward through them. The player chooses to keep or discard it. If they report the game, they can attach it (optional). |
| Katika server | Report endpoint accepts the optional attached replay (size-limited, marked as coming from the player's phone, never trusted). Once R1 exists: fetch the real record by the bet's session, compare it with the attached replay, and show the admin `matches`, `diverges at move N`, or `no replay`. |

Decisions are made from beta-gamer's record only. A player's replay is a claim to check,
never proof.

## Done when

- [ ] `GET /v1/sessions/{id}/record` returns the shape above for every participant's session.
- [ ] Another tenant's session id answers `404`.
- [ ] Each game's move shape and `replayVersion` are in the API docs; socket and record match.
- [ ] Retention period and the pool caveat are written in the docs.
