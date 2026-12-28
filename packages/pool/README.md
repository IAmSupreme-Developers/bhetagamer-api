# @beta-gamer/pool

8-ball pool for beta-gamer. One pure, dependency-free package that a server and any client run, so a shot plays out the same everywhere.

- **Deterministic.** The same state and shot give the same result on every JS engine (V8, JavaScriptCore, Hermes): only `+ - * /` and `Math.sqrt/floor/abs/min/max` are used, with own `sin`, `cos` and `atan2` (`src/mathx.ts`).
- **Plain JSON state**, never mutated. Balls have a fixed id (`y1..y7`, `r1..r7`, `b`, `w`) and one canonical order (index 0-6 yellow, 7-13 red, 14 black, 15 cue ball).
- **Both sides can run it.** A client calls `simulateShot` the moment the player releases the shot, so the balls start moving instantly with no round trip. The server runs the same call and its answer is the one that counts; if they differ, the client snaps to the server's board.
- **Not in the package:** sockets, matchmaking, wall-clock timers, rendering, wallet/betting. The server owns the AFK timers and calls `autoShot` when the player ran out of time.

```ts
import { initialState, simulateShot, autoShot, resolvePoolConfig, buildMatchRecord, RULES_VERSION } from '@beta-gamer/pool';

let state = initialState();                       // player 0 to break
const r = simulateShot(state, { power: 60, rotation: 0.02 }, { recordEvery: 3 });
if (r.ok) {
  state = r.state;                                // new board, turn, groups, scores, ballInHand, foul, gameOver, winner
  r.outcome;                                      // { foul, gameWon, winner, switchTurn }
  r.events;                                       // first_hit, pot, group_assigned, foul, game_over
  r.trajectory;                                   // frames for a replay (only when recordEvery is given)
}
```

## The rules it plays (the game's original rules, unchanged)

Two players, one group each (red or yellow, assigned by the first coloured ball potted). Pot your group to keep the turn. A foul passes the turn and gives the next player **ball in hand**. Fouls: the cue ball touches nothing first, touches the other group first, touches the black before 7 balls are potted, pots the cue ball, or pots a wrong-colour ball (that also gives the opponent a point). Potting the black wins after 7 balls, and loses if done earlier. There is **no** cushion rule, called pocket or special 8-ball-on-the-break (the old README listed them; the code never had them). `STATUS.md` lists the oddities that are pinned by tests.

## Shot

`{ power, rotation, cue? }`: `power` is positive and cut to `MAX_SHOT_POWER` (75); `rotation` in radians (0 = towards +x); `cue` is where to put the cue ball first when the state has `ballInHand` (ignored if the spot is illegal; check with `canPlaceCue(state, pos)`). Rejections: `game_over`, `bad_power`, `bad_rotation`.

## Config (set when the match is created)

`resolvePoolConfig(gameRules, sharedAfk)` never throws and cuts values to bounds:

| key | meaning | default | bounds |
| --- | --- | --- | --- |
| `afk.timeoutMs` | time to take a shot | 90 000 | 5 000 - 600 000 |
| `afk.warnMs` | when the warning is sent | 60 000 | 1 000 - timeout - 1 000 |
| `maxAutoShots` | automatic shots in a row before a forfeit (0 = forfeit at the first timeout) | 0 | 0 - 10 |

The server counts automatic shots in a row (a real shot resets the count), calls `autoShot(state)` when the timeout fires while the count is below `maxAutoShots`, and forfeits when it is not.

`autoShot(state)` is deterministic and deliberately plain: a firm tap (`AUTO_SHOT_POWER` 25) straight at the nearest ball the player may legally hit first, with the cue ball put on the first free spot of a fixed scan under ball in hand. It keeps the player in the match without playing it well.

## The match record

`buildMatchRecord(setup, actions, { boards? })` replays the actions from the rack with the same simulation and returns `{ setup, moves, snapshot: { state, shots, result }, rulesVersion }`. Actions: `shot {player, power, rotation, cue?, auto?}`, `afk`, `resign {player}`, `leave {player}`. A record is a chain of shots: each carries the input, and the board before is the board after the previous one, so the whole chain can be replayed and checked. `boards: true` also stores the board after every shot (`[x, y, inHole]` per ball). `verifyMatchRecord(record)` rebuilds it from `moves` and says whether it matches. 60 shots without boards are about 6 000 characters.

## Tests

`pnpm test` (inside this package). The differential test plays 120 games x 14 shots (`POOL_DIFF_GAMES` raises it) on the ORIGINAL server simulation kept in `reference/` and on the package from the same position, and compares the potted set, fouls, turn, groups, scores, winner and every ball position (worst difference measured 0.0008 px). `vectors/pool.json` is recorded from the original and replayed (`import vectors from '@beta-gamer/pool/vectors'`). A hygiene test bans engine-dependent APIs in `src`.
