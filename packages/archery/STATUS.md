# @beta-gamer/archery: status

Package version 0.1.0. Last updated 6 Dec 2026. Same layout, scripts and vectors format as the finished sibling packages.

## Done (all "ran")

- Stages 0 to 7 of the plan. Source: src/{types,rules,mathx,scene,physics,match,archery,index,version}.ts. Pure TypeScript, no dependencies, no Math.random, Date.now, Node built-ins, and none of the engine-dependent Math functions (own sin/cos, mulberry32, + - * / sqrt only).
- `tsx --test test/*.test.ts`: 51 tests pass. They cover: sin/cos accuracy, determinism, range and wind directions, over/short/low/wide outcomes, `suggestedAim` hitting the X ring for every bow/arrow/scene with sway and error removed (450 shots), secret error bounds, sway, input rejections, scene ranges and shoot-out escalation, every phase transition and every rejection reason, auto-shots and forfeit, shoot-out, `removePlayer`, wire round trip, random garbage input, hygiene scan of src, README is generated and current, exact public API list, and 5 groups of frozen vectors (108 scenes, 98 shots, 20 sway, 12 matches with 95 steps).
- Independent check: `test/oracle.ts` is a separately written RK4 simulation (0.5 ms step). Over 813 shots the package agrees to within 1.6 cm at the target plane (limit 2 cm; the X ring is 3.7 cm).
- `tsc --noEmit` passes; declaration emit works. ESM, CJS and IIFE bundles built with esbuild, each loaded and a match started; no banned API in the output; about 21 to 24 KB unminified. `npm pack --dry-run` lists only dist, vectors, README, package.json.

## Not run (needs network or other repos)

- `pnpm build` with tsup itself (not installed). `npm publish`, CI, a bundler or Metro smoke test in a real app, and running under Hermes itself (the code avoids the functions that differ; not executed there).
- Stage 9 (client). Waiting for the test client under /games/archery/*.
- Stage 8 is done in the server repo (below) but its socket handlers could not be run here: the repo's dependencies (socket.io and others) are not installed in this workspace. `actions.ts` and its test ran; `socket-handlers.ts` was only parsed.

## Decisions (see the plan document for the full list)

- Outcomes: `low` = landed on the floor before the target; `short` = reached the target plane under the face; `over` = above the face; `wide` = beside it.
- Aim is in degrees (yaw + right, pitch + up). Launch speed = maxSpeed * sqrt(draw). Quadratic drag against the wind. Step 10 ms, second-order position update.
- The package never reads a clock: every action takes `nowMs` from the caller. `holdMs` is capped at the time the server saw since aiming began plus 250 ms.
- Ready timeout = aiming starts with no penalty. Shot timeout = a dud auto-shot (draw 0.3, flat, recurve, carbon); a real shot resets the in-a-row count; at `maxAutoShots` the player forfeits.
- Tie after regulation: shoot-out ends with stronger wind (up to 2x) and a farther target (up to +15 m); the first extra end that changes the totals decides. Safety stop after 10 extra ends gives a draw (winner null).
- No shared config across games.

## Notes for the owner

- Catalogue numbers (bows, arrows, sway, residual 0.15 degrees, default 6 ends) are first guesses and need playtesting. At 5 m/s a crosswind moves a 70 m shot about 0.4 m, most of the 0.61 m radius.
- Vectors file is about 0.9 MB because shot results carry the arrow path for animation.

## Server integration notes (for Stage 8)

- Per shot the server must pick a fresh `secretSeed` (32-bit integer) it did not reveal earlier, pass `nowMs` from its own clock, and run timers from `status(state)` (`readyAvailableAt`, `readyDeadline`, `shotDeadline`), calling `applyTimeout('ready'|'shot')`.
- Legacy `archery:shoot {aimNorm, power}` cannot be mapped exactly (the old client picked the hit point). The adapter should translate by treating it as a new-model shot or reject old clients; this is a decision for the server owner.
- Events to emit: the package's events one to one; `shot_resolved` carries the revealed `secretSeed` and path.

## Stage 8: server wiring (done, 6 Dec 2026)

- `src/lib/games/archery/ArcheryEngine.ts` is deleted; `rules.ts` keeps only the 1v1 match config. New `actions.ts` (pure functions, tested in `test/archery-package.test.ts`, 8 tests) and a rewritten `socket-handlers.ts`.
- gameData is `{ match, sessionId, afkTimeoutEnabled }`, where `match` is the package state (plain JSON, so Redis needs no engine rebuild). The server picks the match seed and a fresh `secretSeed` per shot with `crypto.randomBytes`, and passes `Date.now()` as `nowMs`.
- Timers: one per room, from `status()`: the ready timeout while waiting for `ready`, the shot clock while aiming; each calls `applyTimeout`. A paused room (player dropped) is not penalised: the timer looks again every 2 s. The old 45 s/60 s AFK timer is gone; `afkTimeoutEnabled: false` turns the new timers off.
- Socket contract: client sends `archery:ready {roomId, playerId}` and `archery:shoot {roomId, playerId, bowId, arrowId, yawDeg, pitchDeg, draw, holdMs}` (inputs only; any hit point or points sent is ignored). Server sends `game:started {roomId, players, state, rules, totals, status, events}` and one `archery:update {events, state, rules, totals, status}` per action; `game:over {winner, winners, totals, reason}` with reason `game_over`, `forfeit`, `draw` or `disconnect`. A draw has no winner, so tenants see a draw. Join/reconnect/spectate payloads are the same view.
- The old `archery:shoot {aimNorm, power}` and `archery:shot` are removed (decision: the old payload did not carry what the new model needs, so keeping it would have meant a second, weaker way to shoot).
- `game-configs.ts`: archery `maxGroups` 4 to 2 (1v1 only). `ArcheryEventBus.ts` / `ArcheryControllerContext.ts` (client-side controller bus) are untouched.

## Match record (28 Dec 2026)

- `buildMatchRecord(setup, moves)` added (`src/record.ts`), exported with `compactState` and the types `ArcheryAction`, `ArcheryMatchSetup`, `ArcheryMatchRecord`, `ArcheryRecordRejection`, `MatchRecordResult`. It replays four kinds of action from the match as it began: `ready {playerId, nowMs}`, `shot {playerId, nowMs, secretSeed, input}`, `timeout {kind, nowMs}` (a timer the server ran) and `leave {playerId}`. Every action carries the server's clock reading because `ready` is refused before the pause is over and a shot's hold time is capped by the time the server saw; a shot carries the `secretSeed` the server picked for it (public once the shot is taken). Result: `{ ok: true, record: { setup, moves, snapshot, rulesVersion } }` or `{ ok: false, reason, at }` (`at` = index of the first illegal action, `-1` for a setup `createMatch` refuses, reason `bad_setup`).
- `snapshot` is the final state **without the flight paths** (`compactState`): the paths are only for animation, and with them a six-end match is far above the 20,000 characters katika keeps per part. Replaying `moves` from `setup` rebuilds the full state, paths included.
- Tests (`test/match-record.test.ts`, 10): empty match, bad setups refused, 240 random matches (normal shots, ready and shot timeouts, a leaver in one match in seven, ends 1 to 3 so ties and shoot-outs happen) where the record equals the final state and its moves equal what was played, size under 20,000 characters for a 6-end match, illegal actions give reason and index, anything after the end is `game_over`, garbage never throws, input not mutated and the record survives JSON, extra fields are not kept, a record rebuilds from its own setup and moves. There is no original engine to compare with (archery is a redesign, section 4a of CLAUDE.md), so the oracle is the package's own step functions driven by the test.
- Mutation check (each made the tests fail, then restored and compared with `cmp`): wrong `at`; paths kept in the snapshot; moves kept by reference; `secretSeed` dropped; last action skipped; setup config not resolved; state not advanced between actions; `leave` not recorded.
- API test updated: two new exports. 62 tests in the package, all passing.
