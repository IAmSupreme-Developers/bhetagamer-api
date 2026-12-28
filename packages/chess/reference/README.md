# reference/

Read-only evidence, not part of the package. These are verbatim copies of the server's original chess files (before the package), kept so the
behaviour the package preserves can be compared with it: the move handling and clock arithmetic in `handlers/game-move.ts`, the fixed
timers in `timers.ts` and `handlers/matchmaking.ts`.

- Original path: `src/lib/games/chess/` in the beta-gamer API repo (commit 3752013, "Initial commit"; unchanged until the chess package work, 28 Dec 2026).
- Not edited. The files import the server tree, so they do not run on their own. The package's differential test (`test/original.test.ts`)
  re-states the original handler's move and clock logic line by line from `handlers/game-move.ts` and compares the package with it.

sha256 of each original file:

```
d1cf733a2884c85e470e057c72c4ed9467d0ce49b92439e466bc02b8249188d1  timers.ts
eff494652e16eaae1df0e3676c34c8b16149de9b8522614d9fc7b628902cc81f  types.ts
560140861a664cd4f84c7c4cd59b36f16556d364fd4eb64ffec3c383db4e759a  session.ts
7adda8b3292c94419c1d83f8fbb93c71dda6e42a014d3348dab4809cdc769f43  socket-handlers.ts
40435d5c2acfcc75b9aa590b1fc2aff35373db157e00edfda29f554a7b90b83f  handlers/game-control.ts
a3e1e10843115b0ea672361b1f283af38cc334bd92ad936ebd1ac48d6dff707b  handlers/game-move.ts
025451a6d6c2aa0b6b980e80155c647fd7048b5af2c0cbabb9ac85615fc2fbbe  handlers/matchmaking.ts
```

This folder is excluded from the build, the typecheck and the published files.
