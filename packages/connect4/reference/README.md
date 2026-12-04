# reference/

Read-only evidence, not part of the package. `Connect4Engine.ts` is a verbatim copy of the server's original engine:

- Original path: `src/lib/game-engine-multi/Engines/Connect4Engine.ts` in the beta-gamer server repo (beta-gamer-main).
- sha256 of the original: `2ed98f2b230739deaf750e1ef95cb9abf96e63281149b114242a138218896c5f`
- Not edited. It has no imports, so it runs as is under tsx.

It exists so `test/differential.test.ts` can prove the package behaves exactly like the engine the server ran before. This folder is excluded from the build, the typecheck (tsconfig `include` is `src` only) and the published files (`files` in package.json). Do not edit it. If a difference ever shows up, the package is wrong unless the owner approves a behaviour change, which is a major version.
