# vectors/ludo.json is frozen

Every entry's `expect` was recorded from the ORIGINAL server engine (`reference/`), not from this package.
The package must reproduce every entry exactly.

- **Never edit or delete an existing entry** to make a test pass. If an entry must change, legal-move or
  result semantics changed, and that is a major version bump (plan section 2, L1).
- **Appending is fine:** add a spec to `scripts/vector-specs.ts` and run `npx tsx scripts/record-vectors.ts`.
  It only adds entries whose name is new; existing entries are written back untouched.
- Shape: `{ format, vectors: [{ name, tags, rules, colors, playerIds, state, action, expect }], replays: [...] }`.
  `rules` is `"default"`, `"classic"`, `"fast"`, or an override object applied to the default rules.
  `state` is the wire state before the action; `expect` is `{ ok: true, state }` or `{ ok: false, reason }`.
  A replay starts from a fresh game and applies `actions` in order; `expect.state` is the final wire state.
- Two entries per rule are tagged Q4 and Q5: their `rules` overrides are deliberately ignored by the package,
  so those entries carry the standard-board behaviour (see their `note`).
