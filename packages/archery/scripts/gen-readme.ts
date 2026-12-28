// Writes README.md from the real constants so numbers in the docs can never drift from the code.
import { writeFileSync } from 'node:fs';
import { ARROWS, BOWS, DEFAULT_CONFIG, RINGS, RULES_VERSION } from '../src/index';

export function readme(): string {
  const c = DEFAULT_CONFIG;
  return `# @beta-gamer/archery

Pure archery rules and shot physics, version ${RULES_VERSION}. No dependencies, no clock, no randomness: the same inputs always give the same result, on a server or in any client (Node, browser, React Native/Hermes).

The client sends only **inputs** (aim, draw, hold time, bow, arrow). The package works out where the arrow lands. A client never says where it hit.

## Quick start

\`\`\`ts
import { Archery, suggestedAim } from '@beta-gamer/archery';

const { game, events } = Archery.create(['alice', 'bob'], { seed: 12345, nowMs: Date.now() });
// events[0] is end_started with the scene (target, wind, sway seeds, pickup positions)
game.ready('alice', Date.now());                         // next shooter confirms (not before minPauseMs)
game.shoot('alice', { bowId: 'recurve', arrowId: 'carbon', yawDeg: 0.4, pitchDeg: 5.2, draw: 1, holdMs: 900 },
  { nowMs: Date.now(), secretSeed: 987654321 });         // server picks a fresh secretSeed per shot
game.timeout('shot', Date.now());                        // server calls this when its timer fires
\`\`\`

The package never reads a clock: pass your own \`nowMs\` (integer milliseconds). The server owns the timers. \`status(state)\` returns \`readyAvailableAt\`, \`readyDeadline\` and \`shotDeadline\` so you know what to schedule.

## Match flow

Each **end** is one arrow per player; the first shooter alternates. A new scene (target distance and height, wind, sway pattern, pickup positions) is generated for every end and is shared by both players. Phases: \`awaiting_ready\` then \`aiming\` then back to \`awaiting_ready\` for the other player, and finally \`resolved\`.

- \`ready\` is sent only by the next shooter and is refused with \`too_early\` before \`minPauseMs\` has passed. If it does not arrive by \`readyTimeoutMs\`, the server calls \`timeout('ready')\` and aiming starts anyway.
- If the shot clock (\`shotClockMs\`) runs out, \`timeout('shot')\` fires an auto-shot (a weak, flat dud that lands on the floor). After \`maxAutoShots\` in a row the player forfeits. A real shot resets the count.
- After ${c.ends} ends the higher score wins. A tie goes to a shoot-out: extra ends with stronger wind and a farther target, until one end breaks the tie (safety stop after ${c.shootOutMaxEnds} extra ends = draw).
- 1 versus 1 only. Tournaments are built above the game.

## The shot

Launch speed = \`bow.maxSpeed * sqrt(draw)\`. The arrow flies with gravity and quadratic air drag measured **against the wind**. Aim is in degrees (yaw + is right, pitch + is up). What actually leaves the bow is aim + **hand sway** + a small **secret error**.

- **Sway** is public: \`swayAt(scene, shooterIndex, bow, draw, holdMs)\` gives the exact wobble, so a client can draw a moving crosshair. It grows with draw and with a long hold, so releasing at the right moment is a skill.
- **Secret error** (up to ${c.residualMaxDeg} degrees, scaled by the arrow) comes from the \`secretSeed\`, which the server reveals only after the shot. A perfect input is not a guaranteed bullseye.
- Outcomes: \`hit\` (with ring and points), \`over\` (passed above the face), \`short\` (reached the target but below the face), \`low\` (landed on the floor before the target), \`wide\` (missed to the side).

## Showing the wind (please do not exaggerate)

\`scene.windSpeed\` is metres per second and \`scene.windDirDeg\` is the direction the wind blows **toward** (0 = toward the target, 90 = to the player's right). Animate and play sound as you like, but keep it faithful: a 1 m/s breeze should look like a breeze. At ${c.maxWindSpeed} m/s a 70 m shot drifts about 0.4 m, which is most of the target radius (0.61 m).

## Equipment

| Bow | Max speed (m/s) | Sway (deg at half draw) |
| --- | --- | --- |
${BOWS.map((b) => `| ${b.id} | ${b.maxSpeed} | ${b.swayDeg} |`).join('\n')}

| Arrow | Drag | Error multiplier |
| --- | --- | --- |
${ARROWS.map((a) => `| ${a.id} | ${a.drag} | ${a.spread} |`).join('\n')}

Pickup positions (\`scene.bowPickups\`, \`scene.arrowPickups\`, x and y from 0 to 1) change every end, so there is no fixed winning setup to memorise. How to draw the pickup is up to the client.

## Rings

${RINGS.map((r) => `${r.label} (${r.points})`).join(', ')}. Radii are fractions of the 0.61 m face radius: ${RINGS.map((r) => r.radiusNorm).join(', ')}.

## Defaults (override with \`config\`)

\`\`\`json
${JSON.stringify(c, null, 2)}
\`\`\`

Overrides are clamped, unknown keys and bad values are ignored (\`resolveArcheryRules\`).

## Match record

\`buildMatchRecord(setup, moves)\` replays a finished match from how it began and returns \`{ ok: true, record: { setup, moves, snapshot, rulesVersion } }\` or \`{ ok: false, reason, at }\` (\`at\` is the index of the first action that is not legal). \`setup\` is \`{ players, seed, nowMs, config? }\`. Each move is one of \`{ type: 'ready', playerId, nowMs }\`, \`{ type: 'shot', playerId, nowMs, secretSeed, input }\`, \`{ type: 'timeout', kind: 'ready' | 'shot', nowMs }\` or \`{ type: 'leave', playerId }\`, with the server's own clock reading and the secret seed it picked for each shot. The snapshot is the final state without the flight paths (\`compactState\`), so it stays small; replaying the moves rebuilds the paths.

## Rejections

Every action returns \`{ ok: true, state, events }\` or \`{ ok: false, reason }\`. Reasons: \`game_over\`, \`not_your_turn\`, \`wrong_phase\`, \`too_early\`, \`bad_input\`, \`bad_equipment\`, \`draw_too_low\`. A rejected action never changes the state. States are plain JSON (\`toWire\` / \`fromWire\`) and are never mutated.

Events: \`end_started\`, \`ready\`, \`shot_resolved\` (carries the revealed \`secretSeed\` and the arrow \`path\` for animation), \`autoshot\`, \`end_over\`, \`forfeit\`, \`match_over\`.

## Test vectors

\`@beta-gamer/archery/vectors\` is a JSON file of frozen scenes, shots, sway values and whole matches. Another implementation can replay it to prove it agrees.
`;
}

if (process.argv[1] && process.argv[1].endsWith('gen-readme.ts')) {
  writeFileSync(new URL('../README.md', import.meta.url), readme());
  console.log('README.md written');
}
