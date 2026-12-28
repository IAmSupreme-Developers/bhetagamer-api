# @beta-gamer/pool STATUS

28 Dec 2026, 0.1.0. Built in one session from the original server simulation and shared lib (copies and sha256 in `reference/`).

## What ran

- Package tests: 29 pass (differential 1,603 shots on the original, 84 vectors, rules by hand, config, auto-shot, record, hygiene).
- Mutation check: 21 deliberate breaks of the package (friction, collision damping, cushion damping, pocket size, the 7-ball black rule in both places, turn switching, wrong-colour point, no-first-hit foul, ball in hand, power cap, placement check, collision skip, auto-shot boundary and power, record turn check and verify, config bounds, own sine, rack ids). All were caught; two (the 7-ball boundary in the rules and in the auto-shot) first survived, so boundary tests at 6 and 7 balls were added.

## Not run

- Hermes / React Native / JavaScriptCore (the maths is exact-operations only; the claim of bit equality across engines rests on that design and the hygiene test, not on a run).
- `tsup` build (`pnpm build`): run `npm install` here first.

## Observed in the original, kept on purpose (each has a test)

- A wrong-colour pot gives the OPPONENT a point and is a foul.
- The black may be hit or potted only when the player's match score is 7 or more. The score counts balls potted, including a point the opponent was given, so "7" is a count, not "my group is empty".
- `ballInHand` is `foul`. Nothing else decides it.
- The cue ball's wire flag `visible`: the original left it `false` after the cue ball was potted and the next shot was played with no new spot placed. The package says `visible = !inHole` always (cosmetic; the one deliberate difference, noted in `test/original.test.ts`).
- With ball in hand and no legal `cue` given, the shot starts from where the cue ball was. If it was potted that is inside the pocket, so the shot is a foul at once. (Clients should always send a spot.)
- Cushion contact after the first hit is not required (the original code for it is commented out; the old README claimed it was done).
- Two balls exactly on the same spot are pushed along +x (what `atan2(0, 0) = 0` gave); the unit-vector form would otherwise divide by zero.

## Changed from the original, numerically only

The collision used `Math.atan2`, `Math.cos`, `Math.sin`; the shot used `Math.cos`/`Math.sin`. The package uses unit vectors for the collision and its own `sin`/`cos` for the shot angle. Results differ only in the last bits (worst 0.0008 px after a whole shot; no potted set, foul or turn differed in 1,603 + 84 shots).

## Open for the owner

- Rule gaps listed in the old README (cushion rule, called pocket, 8-ball on the break): D9 says keep today's behaviour. They can be added later behind config switches, default off.
- Auto-shot type (`autoShot` is a plain tap at the nearest legal ball, not a pot-seeking shot).
- One frame vs a race to N frames, and a configurable table: not done.
