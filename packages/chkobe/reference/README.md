# reference/

Read-only evidence, not part of the package. These files are copies of what the beta-gamer server ran before this package existed, so `test/differential.test.ts` can prove the package behaves exactly like the original engine.

| File here | Original path (beta-gamer server repo) | sha256 of the original | Edits |
| --- | --- | --- | --- |
| `ChkobeEngine.ts` | `src/lib/games/chkobe/ChkobeEngine.ts` | `86cdb89133de9bd6e2fdaf755d1a8aecf6ec9d810b941d80f197afd0a481af51` | Two import paths only (`../../game-engine-multi/teams` and `../shared/bot-bias` now point into `./support/`). |
| `rules.ts` | `src/lib/games/chkobe/rules.ts` | `0ac4208ae94a40be84933a797ff192abb59a7694059bdc2683277095573fd6c1` | One import line replaced by a local `MatchConfig` type (the server's own type cannot be imported here). The rules table is untouched (it still says players 4 to 8, which is the original, wrong, value the package corrects). |
| `support/teams.ts` | `src/lib/game-engine-multi/teams.ts` | `483e2f3762b6f95f26a61f76fa3d19ae69338a6a802c5085168c6513763575fc` | None (byte for byte). |
| `support/bot-bias.ts` | `src/lib/games/shared/bot-bias.ts` | `87cdc891539347b3184e69c9ea84d4109a8732bc74b5c1363a18101b12ac5558` | None (byte for byte). |

This folder is excluded from the build, the typecheck (tsconfig `include` is `src` only) and the published files. Do not edit it. If a difference ever shows up, the package is wrong unless the owner approves a behaviour change, which is a major version.
