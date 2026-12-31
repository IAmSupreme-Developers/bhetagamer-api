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
  afk?:    TurnLimits;     // the turn limits the server enforces for this match (section 5)
  clock?:  TurnClock | null; // the clock running right now: the first player's roll
  serverNow?: number;      // the server's time (ms since epoch) when this was sent
}
```

`afk`, `clock` and `serverNow` are also sent in `game:reconnected` and
`game:spectate:joined`, so a client that comes back mid-turn can resume its
countdown. They are optional: a client that ignores them keeps working.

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

### `ludo:turn_clock` — who must act now, and by when

```ts
{
  playerId:  string;              // whose clock this is
  action:    'roll' | 'move';     // what they must do: roll the die, or move a token
  timeoutMs: number;              // the limit for this action (after clamping)
  warnMs:    number;              // when the server's own warning would fire
  deadline:  number;              // server time (ms since epoch) when the clock runs out
  serverNow: number;              // server time when this was sent
}
```

Sent every time a turn hands over: after a roll that leaves a token to move
(the **move** clock), after a roll that passes the turn, after a move, and
after a forfeit (the next player's **roll** clock). The previous clock is
over as soon as the next `ludo:rolled` / `ludo:moved` arrives.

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

`reason` is currently `'game_over'` (someone finished all 4 tokens),
`'afk_timeout'` (a player was forfeited for inactivity — see section 4) or
`'resignation'` (everyone but one group resigned or was forfeited).

### `ludo:player_forfeited`

```ts
{ playerId: string; reason: 'afk_timeout' | 'resignation'; state: LudoGameState }
```

A player left a match that goes on: they were forfeited for inactivity, or they
resigned (`game:resign`). Their seat is gone from `state` and from the turn order,
and the next player's `ludo:turn_clock` follows. A match goes on while two or more
groups (sides) are still in it and ends when one group is left, so with two
players a resignation ends the match at once (`game:over`, reason
`'resignation'`), and with three or four it does not. The one who resigned gets
this event too and then hears nothing more from the match.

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

## 5. Turn limits (AFK) — set per action, once, when the session is created

A player who does not act in time is warned, then removed and the others
carry on (with two players the other one wins, reason `afk_timeout`).
There are two kinds of action, and each has its own limit:

| Action | When it starts | Default |
| --- | --- | --- |
| **roll** | it is your turn and you have not rolled | 15 s |
| **move** | you rolled and have a token to move | 15 s |

Set them per session with `gameRules.afk`. Ludo reads and validates this
itself; the API passes `gameRules` through untouched:

```http
POST /api/v1/sessions
{
  "game": "ludo",
  ...
  "gameRules": {
    "afk": {
      "rollTimeoutMs": 20000,
      "moveTimeoutMs": 60000
    }
  }
}
```

- `rollTimeoutMs`, `moveTimeoutMs`: the limit for that action.
- `rollWarnMs`, `moveWarnMs` (optional): how far into the turn the server's
  warning fires. Default: 75% of that action's limit. Always at least 1 s
  after the start and 1 s before the timeout.

**The server's bounds win.** Each limit is cut to **5 s to 300 s**; a value
outside that range is adjusted, not rejected, and the match then reports
`afk.clamped: true`. A field that is missing or not a finite number is
ignored on its own; the others still apply.

**Precedence, per action:** `gameRules.afk` first, then the shared
`afkConfig` field below (it applies to both actions), then the 15 s default.

### What your client should do with it

The values that were actually applied (after clamping) arrive with
`game:started`, `game:reconnected` and `game:spectate:joined` as
`afk: { rollMs, rollWarnMs, moveMs, moveWarnMs, clamped }`. Use those, never
the numbers you asked for.

Do not wait for the server's `ludo:afk_warning` to draw the countdown: it
arrives late by design. Count down yourself from `ludo:turn_clock`:

1. On arrival, note your own clock `at` and compute
   `offset = serverNow - at`.
2. The deadline on your device is `deadline - offset`. This stays correct
   even if the device clock is wrong, because only the difference measured
   at arrival is used.
3. Show zero a little **early** (we use 500 ms), because the message took
   time to reach you and the server's clock started before it did.
4. Show your warning when `timeoutMs - warnMs` or less remains.

The server is the only authority. Your countdown is a display: reaching zero
must not end the turn or remove anyone; the server does that. Keep handling
`ludo:afk_warning` as a fallback (an older server, a missed event).

This repository's test page (`/games/ludo`) implements exactly this; see
`src/app/games/ludo/_lib/machine.ts` (`afkCountdown`).

### The shared `afkConfig` field (still supported)

Pass `afkConfig` alongside your existing session-creation request to set
**one** limit for both actions:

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

- `timeoutMs`: how long an inactive turn runs before that player is
  forfeited.
- `warnMs`: when the warning fires. Must be less than `timeoutMs`; if it
  isn't, the platform silently corrects it rather than rejecting the request.

Both values are clamped to a platform-safe range (currently 5 s to 300 s)
regardless of what's requested. The resolved values are echoed back in the
session-creation response under `afkConfig`. Omit it, and `gameRules.afk`,
to use the 15 s defaults.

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