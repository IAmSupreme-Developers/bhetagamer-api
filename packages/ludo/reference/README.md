# reference/

Read-only evidence: the original Ludo server code and Expo board, copied
unchanged except for the two edits listed in SOURCES.md. It is excluded
from the package build, the package typecheck (its tsconfig exclude) and the
published files.

**Why three files end in `.txt`:** the server repo's root tsconfig includes
every `**/*.ts` and `**/*.tsx`, so `next build` type-checks this folder too.
`socket-handlers.ts`, `expo/LudoBoard.tsx` and `expo/useLudoGame.ts` import
modules that only exist in the server and in the Expo app, so they failed that
check. They are documentation only (nothing imports them), so they carry a
`.txt` suffix and no compiler sees them. Their content is byte-identical to the
originals (sha256 in SOURCES.md). Do not rename them back.

The files that tests import (`LudoEngine.ts`, `rules.ts`, `bot-bias.ts`) are
self-contained and stay `.ts`.

Never edit anything here to make something pass. If it must change, the
server changed: record it in STATUS.md and ask the owner.
