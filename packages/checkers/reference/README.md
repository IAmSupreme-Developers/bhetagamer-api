# reference/

Read-only evidence, not part of the package. `CheckersEngine.ts` is a verbatim copy of the server's original engine:

- Original path: `src/lib/game-engine-multi/Engines/CheckersEngine.ts` in the beta-gamer server repo (beta-gamer-main).
- sha256 of the original: `5f292a9fec721a37951aba000fe6223c89fd163a6e2a13b1535fdf5856b5971c`
- Not edited. It has no imports, so it runs as is under tsx.

It exists so `test/differential.test.ts` can prove the package plays exactly like the engine the server ran before. This folder is excluded from the build, the typecheck (tsconfig `include` is `src` only) and the published files (`files` in package.json). Do not edit it. If a difference ever shows up, the package is wrong unless the owner approves a behaviour change, which is a major version.

Known differences, all on purpose (see STATUS.md): the package never trusts a client's capture list, keeps a king that jumps a full circle (the old engine deleted it), and draws after 80 plies without progress using a clock kept in state.
