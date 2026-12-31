/**
 * The list of settings this service lets the owner change. Nothing else is editable.
 *
 * Defaults that stand for a value the code already has are IMPORTED from where that value lives, never copied, so the
 * registry cannot drift from the code (test/settings-registry.test.ts also compares them). The luck settings are new;
 * their default is "off", which is today's behaviour.
 *
 * No consumer reads these yet: moving the Ludo clocks, the matchmaking waits and the dice over is a later step.
 */
import { GAME_MATCH_CONFIGS } from '@/lib/games/shared/game-configs';
import { LUDO_AFK_BOUNDS } from '@/lib/games/ludo/afk';
import type { SettingDef } from './types';

/** The most a matchmaking wait can be set to: the bounds game-configs already enforces on a tenant's request. */
const MATCHMAKING_WAIT = { min: 1_000, max: 60_000 } as const;

export const LUDO_LUCK_MODES = ['off', 'elo', 'catchup', 'random', 'equal'] as const;

const luck = (key: string, rest: Omit<SettingDef, 'key' | 'group' | 'appliesTo' | 'risk'>): SettingDef => ({
  key: `ludo.luck.${key}`, group: 'Ludo luck', appliesTo: 'next-match', risk: 'fairness', ...rest,
});

const LUDO: SettingDef[] = [
  luck('mode', {
    label: 'Mode', type: 'enum', options: LUDO_LUCK_MODES, default: 'off',
    help: 'off keeps today\'s dice. The other modes nudge a seat\'s roll toward its best number; see the multipliers below.',
  }),
  luck('basePct', {
    label: 'Base chance of a nudged roll', type: 'range', min: 0, max: 100, step: 0.5, unit: '%', default: { min: 3, max: 5 },
    help: 'Before multipliers. A seat\'s own value inside this range comes from its Elo.',
  }),
  luck('humanMultiplier', {
    label: 'Human multiplier', type: 'range', min: 0, max: 20, step: 0.5, unit: 'x', default: { min: 1, max: 5 },
    help: 'Used by the elo and catchup modes; random picks one inside it per player at match start.',
  }),
  luck('mediumBotMultiplier', {
    label: 'Medium bot multiplier', type: 'range', min: 0, max: 20, step: 0.5, unit: 'x', default: { min: 1, max: 4 },
    help: 'Easy bots always use 1.',
  }),
  luck('hardBotMultiplier', {
    label: 'Hard bot multiplier', type: 'range', min: 0, max: 20, step: 0.5, unit: 'x', default: { min: 4, max: 10 },
    help: 'Easy bots always use 1.',
  }),
  luck('equalMultiplier', {
    label: 'Same-for-all multiplier', type: 'number', min: 0, max: 20, step: 0.5, unit: 'x', default: 1,
    help: 'The one multiplier every human gets in the equal mode.',
  }),
  luck('capPct', {
    label: 'Highest chance allowed', type: 'number', min: 0, max: 100, step: 1, unit: '%', default: 60,
    help: 'No seat\'s chance goes above this, whatever the multipliers say.',
  }),
  {
    key: 'ludo.luck.bannerText', group: 'Ludo luck', appliesTo: 'next-match',
    label: 'Event banner text', type: 'text', maxLength: 80, default: '',
    help: 'Shown to players while a mode other than off is on. Empty means the app shows the mode\'s own name.',
  },
  {
    key: 'ludo.afk.rollTimeoutMs', group: 'Ludo clocks', appliesTo: 'next-match',
    label: 'Time to roll the die', type: 'int', min: LUDO_AFK_BOUNDS.minMs, max: LUDO_AFK_BOUNDS.maxMs, step: 1000, unit: 'ms',
    default: LUDO_AFK_BOUNDS.defaultMs,
    help: 'Used when Katika does not send its own value for the match.',
  },
];

// A game whose platform wait is 0 (subway-runner: one player, nothing to wait for) is left out: 0 is below the range the
// matchmaker enforces, so the page could not show its own default.
const waits = (cfg: { groupWaitMs: number; lobbyWaitMs: number }) =>
  [cfg.groupWaitMs, cfg.lobbyWaitMs].every((ms) => ms >= MATCHMAKING_WAIT.min && ms <= MATCHMAKING_WAIT.max);

const MATCHMAKING: SettingDef[] = Object.keys(GAME_MATCH_CONFIGS).flatMap((game) => {
  const cfg = GAME_MATCH_CONFIGS[game as keyof typeof GAME_MATCH_CONFIGS];
  if (!waits(cfg)) return [];
  return [
    {
      key: `matchmaking.${game}.groupWaitMs`, group: 'Matchmaking', appliesTo: 'next-match' as const,
      label: `${game}: wait before checking groups`, type: 'int' as const, ...MATCHMAKING_WAIT, step: 1000, unit: 'ms' as const,
      default: cfg.groupWaitMs, help: 'How long to wait before groups are checked for promotion.',
    },
    {
      key: `matchmaking.${game}.lobbyWaitMs`, group: 'Matchmaking', appliesTo: 'next-match' as const,
      label: `${game}: wait for the lobby to fill`, type: 'int' as const, ...MATCHMAKING_WAIT, step: 1000, unit: 'ms' as const,
      default: cfg.lobbyWaitMs, help: 'How long to wait for more players before starting with the minimum.',
    },
  ];
});

export const API_SETTINGS: readonly SettingDef[] = [...LUDO, ...MATCHMAKING];

const KEY_RE = /^[a-z0-9]+(\.[a-zA-Z0-9-]+)+$/;
for (const d of API_SETTINGS) {
  if (!KEY_RE.test(d.key)) throw new Error(`[settings] bad key "${d.key}"`);
}
if (new Set(API_SETTINGS.map((d) => d.key)).size !== API_SETTINGS.length) throw new Error('[settings] duplicate key in the registry');
