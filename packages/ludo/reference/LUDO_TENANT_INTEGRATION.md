# Ludo — Building a Custom UI

This document is for tenants who want to render Ludo with their **own
visual design** — different board art, animations, layout — while
staying correctly in sync with what the server is actually doing.

The core idea: **the server never tells you where anything is drawn.**
It only ever gives you numbers — a token's `position`, a color, a turn
index. You decide what those numbers look like on screen. As long as
your UI maps each number to a *consistent* spot (the same number always
means the same spot, every time), your board will move correctly no
matter how different it looks from ours.

---

## 1. Position numbering — the only thing that actually matters

Every token has a single `position` integer. This is the entire
contract between server and client:

| Range | Meaning |
|---|---|
| `-1` | Still in base — hasn't left home yet |
| `0` – `51` | On the shared 52-square outer ring (absolute board position) |
| `52` – `56` | In that color's own home stretch (`52` = first step in, `56` = last step before finishing) |
| `57` | Finished — reached the center |

The outer ring (`0`–`51`) is **shared by all four colors** — it's one
continuous loop all tokens travel around. Positions `52`–`57` are
**per-color** — each color has its own private 5-square home stretch,
so "position 54" means a different physical square depending on whose
token it is.

You do not need to reproduce our exact board art or our exact 15×15
grid. You only need a rule that says, for a given `(color, position)`
pair, "this is where I draw it" — and apply that rule consistently.

## 2. Turn order and starting positions

Turn order is **red → blue → yellow → green**, clockwise. This is fixed
by the platform, not tenant-configurable.

Each color's ring-entry point (`position: 0`, before it's even moved)
sits at a fixed offset in the shared ring:

| Color | Entry offset on the 52-square ring |
|---|---|
| red | `0` |
| blue | `13` |
| yellow | `26` |
| green | `39` |

Each color's own safe/spawn square is **exactly 8 steps after its own
entry offset** (e.g. red's safe square is ring position `8`, blue's is
`21`, and so on). Don't hardcode these numbers, though — every
`game:started`/`game:reconnected` payload includes the full `rules`
object, and `rules.safeSquares` is the authoritative list of every safe
position on the ring. Read from that, not from this document, so your
UI stays correct automatically if the platform ever adjusts these
values.

If you're building a fully custom board layout (not just reskinning
ours), these are the four anchor points you need to place correctly —
everything else is just "walk the ring in order" from there.

## 3. What you receive over the socket

### `game:started` — fired once, when a match actually begins

```ts
{
  roomId:  string;
  players: Player[];       // full roster, in turn order
  color:   LudoColor;      // YOUR color for this connection
  state:   LudoGameState;  // full initial state — see below
  rules:   LudoRules;      // the ruleset this specific match is using
}
```

### `LudoGameState` — the object you render from, every time it updates

```ts
interface LudoGameState {
  players:          LudoPlayerState[];
  currentTurn:       number;        // index into players[] — whose turn it is
  dice:              number | null; // last rolled value, or null before rolling
  rolled:            boolean;       // has the current player rolled yet this turn?
  consecutiveSixes:  number;
  movableTokens:     string[];      // token ids the CURRENT player may legally move right now
  gameOver:          boolean;
  winners:           string[];      // player ids, in finishing order
}

interface LudoPlayerState {
  id:     string;
  color:  'red' | 'blue' | 'yellow' | 'green';
  tokens: LudoToken[];
  rank?:  number;   // set once this player has finished
}

interface LudoToken {
  id:       string;   // `${color}_${index}`, e.g. "red_2"
  color:    LudoColor;
  index:    number;   // 0-3, which of the 4 tokens this is
  position: number;   // see the table in section 1
  finished: boolean;
}
```

This is the single source of truth for rendering. Every event below
sends you a fresh copy of it — always render from the `state` field of
whatever event you just received, never try to mutate a local copy
incrementally.

### `ludo:phase` — UI choreography hints, not game-state changes

```ts
{ name: 'roll_prompt' | 'roll_animation' | 'show_number' | 'choose_pawn' | 'pawn_animate' }
```

Purely cosmetic sequencing (e.g. "now play the dice-roll animation, now
show the number, now let them pick a token"). Safe to ignore entirely
if your UI doesn't need staged animation — `ludo:rolled` and
`ludo:moved` (below) already carry the real state changes.

### `ludo:rolled` — a player rolled the dice

```ts
{ playerId: string; dice: number | null; state: LudoGameState }
```

`dice: null` means the roll happened but there were no legal moves
(auto-passed) — `state.movableTokens` will be empty in that case.

### `ludo:moved` — a token moved

```ts
{ playerId: string; tokenId: string; state: LudoGameState; hasCapture: boolean }
```

`hasCapture: true` means this move sent an opponent's token back to
base — worth a distinct animation/sound if you want one, but the actual
position changes are already reflected in `state`.

### `game:over` — match finished

```ts
{ winner: string | undefined; winners: string[]; reason: string }
```

`reason` is currently either `'game_over'` (someone finished all 4
tokens) or `'afk_timeout'` (a player was forfeited for inactivity — see
section 4).

### `ludo:player_forfeited`

```ts
{ playerId: string; reason: 'afk_timeout' }
```

### `error`

```ts
{ message: string; code?: string }
```

Sent in response to a rejected `ludo:roll`/`ludo:move` (wrong turn,
game not in progress, etc.) or a rejected room-join request.

## 4. What you send over the socket

### `ludo:roll`

```ts
{ roomId: string; playerId: string }
```

Only valid when it's this player's turn and they haven't already rolled
this turn (`state.currentTurn` matches their index, `state.rolled` is
`false`).

### `ludo:move`

```ts
{ roomId: string; playerId: string; tokenId: string }
```

`tokenId` must be one of the ids currently listed in
`state.movableTokens` — anything else is rejected with an `error`.

---

## 5. AFK timeout — tenant-configurable

By default, a player who goes inactive mid-turn is warned, then
forfeited after **15 seconds** (`15_000` ms). You can override this per
session.

Pass `afkConfig` alongside your existing session-creation request:

```http
POST /api/v1/sessions
{
  "game": "ludo",
  ...
  "afkConfig": {
    "timeoutMs": 30000,
    "warnMs": 22000
  }
}
```

- `timeoutMs` — how long an inactive turn runs before that player is
  forfeited.
- `warnMs` — when the "about to forfeit" warning fires. Must be less
  than `timeoutMs`; if it isn't, the platform silently corrects it
  rather than rejecting the request.

Both values are clamped to a platform-safe range (currently 5s–300s)
regardless of what's requested — an absurdly low or high value doesn't
error, it's just adjusted to the nearest valid bound. Omit `afkConfig`
entirely to use the 15s/11.25s default.

The resolved values (whatever was actually applied, after clamping) are
echoed back in the session-creation response under `afkConfig`, same as
the existing `matchConfig` field already works — check that if you want
to confirm exactly what took effect.

## 6. What tenants do *not* need to worry about

- The exact 15×15 grid, the diamond-shaped center, or any of our own
  pixel/cell coordinates — none of that is part of the contract. Build
  whatever board shape you want.
- Home-base staging layout (where the 4 waiting tokens sit before
  leaving base) — purely visual, `position: -1` just means "not
  started," draw it however fits your design.
- Animation timing — `ludo:phase` events are optional hints; the real
  state is always in `state`.

If something here doesn't match what you're actually seeing over the
socket, treat this document as possibly stale before treating your
integration as broken — it's hand-maintained alongside
`socket-handlers.ts`, not generated from it.