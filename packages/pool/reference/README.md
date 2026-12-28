# reference/

Read-only evidence, not part of the package. Verbatim copies of the pool code as it was before the package (the repo's first commit,
unchanged until the pool package work, 28 Dec 2026): the shared physics and rules under `src/app/games/pool/lib/`, the server's headless
simulation and handler under `src/lib/games/pool/`.

sha256 of each original file (taken before the edits below):

```
a063036660af2f72069b2c29b809cf97045d979369a759f721d4fd412f5fb629  lib/Ball.ts
f5e65de817d324072f674092b0623a3b78313f5464a5518a728e85e1dcfe5b93  lib/GameWorld.ts
6f1b1eedc73287243573ec29fcfac1770e7c248db098f483149869757ce90e1b  lib/constants.ts
3618059ad973b5fce7116c2e778cdf3845cd1e7c8ed7fa6ad168b114cfd704a3  lib/physics.ts
3a460693052a5cdd9bc13f7e4b3ea7d18c74679d1529c4e8ab8538deb378f6e9  lib/rules.ts
41e44ea8e8d1af55a40c4e468de068e087bbd0b73b0e073e8a3036f282134c2a  server/HeadlessPool.ts
19d7039d9101e73f041ac8b9f6b2e209024d1ce54f4cb99e0cd1e6abe3adc606  server/gameDataUtils.ts
56198c13768335dd66b41037a82cf91ee2bb7079eaf4507e8ce2476827542362  server/socket-handlers.ts
3435fa33917c7b58f4a2a33b9dd564bcfb6f0d9605a1a5529fd493d125abd368  server/types.ts
```

Edits (import lines only), so the differential test can run the originals:

- `server/HeadlessPool.ts`: `../../../app/games/pool/lib/physics` and `.../rules` now point to `../lib/physics` and `../lib/rules`; the
  `BallState` import from `GameWorld` (which pulls in browser sprites) became an inline interface with the same fields.

`server/socket-handlers.ts`, `server/gameDataUtils.ts`, `server/types.ts` and `lib/GameWorld.ts`, `lib/Ball.ts` are kept for reading only (they
import the server tree or the browser). This folder is excluded from the build, the typecheck and the published files.
