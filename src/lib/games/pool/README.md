# 8-Ball Pool

A real-time multiplayer 8-ball pool game built on the beta-gamer GaaS platform.

---

## Features

- PvP matchmaking and bot matches (easy / medium / hard)
- Full 8-ball rules — group assignment, fouls, ball-in-hand, black ball win/loss
- AFK timeout — server-side, independent of client connection: 90 s to shoot, warning at 60 s, forfeit at the first timeout. A tenant can change the timeout and the warning and allow a few automatic shots before the forfeit (`gameRules.afk`, `gameRules.maxAutoShots`, see `packages/pool/README.md`)
- Every shot is simulated by `@beta-gamer/pool` on the server (a client may run the same package to start the shot at once; the server's answer is the one that counts)
- Reconnect support — refresh mid-game and resume where you left off
- Game over screen with reason (victory, timeout, disconnect, resignation)
- Pluggable input controller system via event bus
- Customisable assets, control scheme, and theme via props

---

## Rules Implemented

| Rule | Status |
|---|---|
| Group assignment on first pot | ✅ |
| Foul — wrong ball first hit | ✅ |
| Foul — no ball reaches cushion after first hit | ❌ Not implemented (the code for it was switched off in the original; the old README was wrong) |
| Foul — cue ball potted | ✅ |
| Foul — opponent's ball potted | ✅ |
| Ball-in-hand after foul | ✅ |
| Black ball — pot after clearing group | ✅ |
| Black ball — pot before clearing group = loss | ✅ |
| Black ball — foul on black = loss | ✅ |
| 8-ball on the break | ❌ Not implemented (see issues.md) |
| Called pocket | ❌ Not implemented (see issues.md) |

---

## Usage

### React

```tsx
import { PoolBoard } from '@beta-gamer/react';

<PoolBoard
  mode="matchmaking"         // 'matchmaking' | 'bot'
  difficulty="medium"        // 'easy' | 'medium' | 'hard' (bot only)
  controlScheme="two-zone"   // 'two-zone' | 'mouse'
  className="w-full h-full"
/>
```

### React Native

```tsx
import { PoolBoard } from '@beta-gamer/react-native';

<PoolBoard
  style={{ flex: 1 }}
  mode="bot"
  difficulty="easy"
  controlScheme="two-zone"
/>
```

---

## Asset Overrides

Replace any default sprite with your own URL:

```tsx
<PoolBoard
  assets={{
    background:  'https://cdn.example.com/felt.png',
    ball:        'https://cdn.example.com/white.png',
    redBall:     'https://cdn.example.com/red.png',
    yellowBall:  'https://cdn.example.com/yellow.png',
    blackBall:   'https://cdn.example.com/black.png',
    stick:       'https://cdn.example.com/cue.png',
  }}
/>
```

---

## Custom Controller (React only)

Use the event bus to build any input scheme. Controllers must be inside `PoolSDKRoom`.

```tsx
import { PoolSDKRoom } from '@/components/games/pool/PoolSDKRoom';
import { useBus, usePoolState } from '@/lib/games/pool/PoolControllerContext';

function MyController() {
  const bus      = useBus();
  const getState = usePoolState();

  // Fire events to control the game
  // bus.emit('pool:aim',       { rotation: number })     — cue angle in radians
  // bus.emit('pool:power',     { power: number })        — 0 to 75
  // bus.emit('pool:shoot',     {})                       — fire shot
  // bus.emit('pool:placeBall', { x: number, y: number }) — place cue ball (ball-in-hand)

  return null;
}

<PoolSDKRoom
  sessionId="..."
  matchType="bot"
  difficulty="medium"
  onLeave={() => {}}
  controller={<MyController />}
/>
```

### Game coordinate space

The board is always `1500 × 825` game units regardless of screen size.  
`pool:placeBall` coordinates must be within these bounds.

---

## Built-in Controllers

### TwoZoneController (default)
- **Left half** — drag to aim (full 360°). During ball-in-hand: tap anywhere to place ball.
- **Right half** — drag up to set power, lift to shoot. Pull back to 0 to cancel.

```tsx
import { TwoZoneController } from '@/lib/games/pool/controllers/TwoZoneController';

<PoolSDKRoom ... controller={<TwoZoneController canvas={canvas} aimSide="left" powerSide="right" />} />
```

### MouseController
- Mouse move to aim, W/S keys for power, left click to shoot.

```tsx
import { MouseController } from '@/lib/games/pool/controllers/MouseController';

<PoolSDKRoom ... controller={<MouseController canvas={canvas} />} />
```

---

## Bot Difficulties

| Difficulty | Iterations | Behaviour |
|---|---|---|
| Easy | 20 | Random shot sampling — inconsistent |
| Medium | 100 | Reasonable accuracy |
| Hard | 400 | Strong — finds best available shot |

> **Known issue**: Easy bot doesn't feel like a weak player — it picks the best of random samples rather than targeting the nearest/easiest ball. See `issues.md`.

---

## Server Events

| Event | Direction | Description |
|---|---|---|
| `pool:shot` | client → server | Shot fired — board state + velocity |
| `pool:shot:outcome` | client → server | Authoritative post-physics result |
| `pool:shot:made` | server → client | Relay shot to opponent for animation |
| `pool:shot:outcome` | server → client | Relay outcome to opponent |
| `pool:request_board_state` | server → client | Request board state when outcome timer expires |
| `pool:board_state` | client → server | Board state response |
| `game:over` | server → client | `{ winner, reason, detail }` |

---

## Open Issues

See [`issues.md`](../../issues.md) for known unimplemented rules and bot behaviour notes.
