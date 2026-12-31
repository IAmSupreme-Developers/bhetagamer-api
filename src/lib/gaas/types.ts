// The one real list of every game — GameType is DERIVED from this, not the other way around, so
// a new game is added in exactly one place. GAME_TABLE/GAME_MATCH_CONFIGS below still get their
// own compile-time completeness check for free (Record<GameType, ...> forces every key to
// exist); anywhere that needs an actual runtime array of every game (e.g. a request validator)
// should import and reuse ALL_GAMES directly instead of hand-copying this list again — that
// hand-copy is exactly what silently missed 'football' in v1/sessions/route.ts once before.
export const ALL_GAMES = ['chess', 'checkers', 'connect4', 'tictactoe', 'subway-runner', 'pool', 'chkobe', 'archery', 'ludo', 'fight-arena', 'football'] as const;
export type GameType    = typeof ALL_GAMES[number];
export type Plan        = 'starter' | 'growth' | 'pro' | 'enterprise';
export type SessionMode = 'live' | 'test' | 'training';
export type MatchType   = 'matchmaking' | 'private' | 'bot' | 'hosted';
export type KeyType     = 'live' | 'test';

// Map game → supabase table name
export const GAME_TABLE: Record<GameType, string> = {
  'chess':         'sessions_chess',
  'checkers':      'sessions_checkers',
  'connect4':      'sessions_connect4',
  'tictactoe':     'sessions_tictactoe',
  'subway-runner': 'sessions_subway_runner',
  'pool':          'sessions_pool',
  'chkobe':        'sessions_chkobe',
  'archery':       'sessions_archery',
  'ludo':          'sessions_ludo',
  'fight-arena':   'sessions_fight_arena',
  'football':      'sessions_football',
};

export interface PartnerTheme {
  primaryColor?:    string;
  backgroundColor?: string;
  textColor?:       string;
  fontFamily?:      string;
  borderRadius?:    number;
  logo?:            string;
  gameName?:        string;
  hideAttribution?: boolean;
}

export interface Tenant {
  id:               string;
  name:             string;
  email:            string;
  /** Never the plaintext key — only stored/queried as a hash. This is
   *  the first 12 chars, safe to display so a tenant can recognize which
   *  key is which (e.g. "bg_live_a1b2…"). */
  liveApiKeyPrefix: string;
  testApiKeyPrefix: string;
  webhookUrl:       string | null;
  webhookSecret:    string;
  allowedOrigins:   string[];
  theme:            PartnerTheme;
  plan:             Plan;
  isActive:         boolean;
  createdAt:        Date;
}

export interface SessionPlayer {
  id:          string;
  displayName: string;
  /** The player's rating in this game, as the tenant knows it (Katika sends it). Shown to both players; undefined when the tenant sent none. */
  rating?:     number;

  isBot?: boolean;
  difficulty?: 'easy' | 'medium' | 'hard';
  botType?: 'algorithmic' | 'learned';

  /**
   * 🔌 Connection tracking — undefined at session creation, set once the
   * player's own socket actually authenticates, updated (not appended)
   * on reconnect, so a tenant can tell "never showed up" from "showed
   * up then vanished" and act accordingly (e.g. forfeiting a team
   * match). Deliberately NOT included in the JWT roster claim
   * (mintSessionToken strips this — see gaas/service.ts) since a token
   * is immutable the instant it's signed; these fields change over
   * time and belong on the mutable session record only.
   */
  socketId?: string;
  connectedAt?: number;
  disconnectedAt?: number;
}

export interface GameSession {
  id:          string;
  tenantId:    string;
  game:        GameType;
  mode:        SessionMode;
  matchType:   MatchType;
  roomCode?:   string;       // for private and hosted matches
  players:     SessionPlayer[];
  status:      'pending' | 'active' | 'ended';
  result:      GameResult | null;
  createdAt:   Date;
  endedAt:     Date | null;
}

export interface GameResultGroup {
  id: string;
  players: SessionPlayer[];
  won?: boolean;
  /** Finishing place (1 is the winner) for a game that decides several places (ludo, chkobe); absent for a player who finished nowhere. */
  place?: number;
  score?: number;
  finalState?: Record<string, unknown>;
}

export interface GameResult {
  reason:          GameResultReason;
  duration:        number;          // seconds
  winnerGroupId?:  string;          // group id of winner — absent on draw
  groups:          GameResultGroup[];
  finalState?:     Record<string, unknown>;  // global game snapshot
  // legacy — retained for chess supabase column
  winner?:         string | null;
  pgn?:            string;
  fen?:            string;
}

export type GameResultReason = 'checkmate' | 'resignation' | 'timeout' | 'disconnect' | 'draw' | 'collision' | 'game_over' | 'cancelled';

// ─── Bot types ────────────────────────────────────────────────────────────────

export type BotType       = 'algorithmic' | 'learned';
export type BotDifficulty = 'easy' | 'medium' | 'hard';
export type BotRating     = 3 | 4 | 5;
export type TrainingTrigger = 'manual' | 'auto' | 'pgn_import' | 'challenge';
// Same derive-from-a-const pattern as ALL_GAMES/GameType above — four separate dashboard/v1 bot
// routes used to hand-copy this list themselves; now they import ALL_BOT_GAMES instead.
export const ALL_BOT_GAMES = ['chess', 'checkers', 'connect4', 'tictactoe', 'ludo'] as const;
export type BotGameType   = typeof ALL_BOT_GAMES[number];

export interface TenantBot {
  id:                 string;
  tenantId:           string;
  game:               BotGameType;
  name:               string;
  /** Player ID from the tenant's own user system — used as the bot's identity in games */
  playerId:           string;
  /** Display name shown to opponents in-game */
  displayName:        string;
  botType:            BotType;
  matchmakingWeight:  number;
  // algorithmic
  difficulty?:        BotDifficulty;
  // learned
  targetRating?:      BotRating;
  currentRating?:     number;   // 1–5, system-computed
  displayRating?:     number;   // 1–5, optional tenant override
  modelData?:         BotModelData | null;
  retrainThreshold:   number;
  gamesSinceRetrain:  number;
  lastTrainedAt?:     Date | null;
  isActive:           boolean;
  createdAt:          Date;
}

/** Learned bot policy — one MovePolicy per grade level */
export interface BotModelData {
  version:   number;
  trainedAt: string;
  policies:  Record<number, MovePolicy>;  // key = grade 1–5
}

/** Per-grade move policy built from game records */
export interface MovePolicy {
  grade:        number;
  recordCount:  number;
  // chess: position hash → { move: san, weight: number }[]
  // checkers/connect4/tictactoe: state hash → { move: any, weight: number }[]
  openings?:    Record<string, WeightedMove[]>;
  positions:    Record<string, WeightedMove[]>;
  searchDepth:  number;   // max minimax depth allowed at this grade
  blunderRate:  number;   // 0–1, only used when display_rating < current_rating
}

export interface WeightedMove {
  move:   unknown;
  weight: number;
}

export interface BotMatchmakingConfig {
  tenantId:         string;
  game:             BotGameType;
  fallbackDelaySec: number;
  enabled:          boolean;
}

export interface GameRecord {
  id:               string;
  tenantId:         string;
  game:             BotGameType;
  sessionId:        string;
  players:          GameRecordPlayer[];
  moves:            unknown[];   // game-native format
  result:           GameResult;
  playerGrades?:    Record<string, number>;  // playerId → 1–5
  usedForTraining:  boolean;
  createdAt:        Date;
}

export interface GameRecordPlayer {
  id:          string;
  displayName: string;
  grade?:      number;
}

export interface BotTrainingJob {
  id:          string;
  tenantId:    string;
  botId:       string;
  game:        BotGameType;
  trigger:     TrainingTrigger;
  recordsUsed?: number;
  status:      'pending' | 'running' | 'done' | 'failed';
  error?:      string;
  startedAt?:  Date;
  finishedAt?: Date;
  createdAt:   Date;
}

// ─── Matchmaking types ─────────────────────────────────────────────────────

export interface MatchConfig {
  groupMinSize: number;
  groupMaxSize: number;
  groupWaitMs: number;
  minGroups: number;
  maxGroups: number;
  lobbyWaitMs: number;
}

/**
 * Optional, tenant-requested AFK timeout override — a separate concern
 * from MatchConfig (that's matchmaking shape; this is in-game turn
 * timing), so it's its own type rather than a bolted-on field.
 * timeoutMs = how long an inactive player's turn runs before forfeit;
 * warnMs = when the "you're about to forfeit" warning fires, always
 * less than timeoutMs. Always platform-bounds-clamped at mint time
 * (see resolveAfkConfig in shared/game-configs.ts) before being
 * trusted, same discipline as MatchConfig.
 */
export interface AfkConfig {
  timeoutMs: number;
  warnMs: number;
}

export interface MatchPlayer {
  playerId: string;
  socketId: string;
  username: string;
  rating: number;
  sessionId?: string;
  tenantId?: string;
  sessionMode?: 'live' | 'test' | 'training';
}

export interface MatchGroup {
  id: string;
  players: MatchPlayer[];
  rating: number;
  createdAt: number;
}

/**
 * How a match came to be started, sent on the `match.started` webhook so a tenant can tell a match it asked for from one
 * somebody else started. `queue`: the public queue. `hosted_rest`: the tenant's own backend, through /v1/matchmaking/hosted/*.
 * `hosted_socket`: a connected player, through the hosted:submit_group / hosted:start_match socket events (`initiatedBy` is
 * that player). `hosted`: a hosted start whose game does not say which of the two.
 */
export interface MatchStartInfo {
  origin: 'queue' | 'hosted_rest' | 'hosted_socket' | 'hosted';
  /** The player whose socket started the match. Only set for `hosted_socket`. */
  initiatedBy?: { playerId: string; sessionId?: string };
}

/**
 * The resolved match structure passed to onMatchFound.
 * groups is Array<MatchGroup> — each MatchGroup is one team/side.
 * The nested player arrays within each group are the teammates.
 * e.g. 1v1 Chess  → [[p1], [p2]]
 *      4p Ludo    → [[p1], [p2], [p3], [p4]]
 *      2v2 teams  → [[p1, p2], [p3, p4]]
 */
export interface MatchResult {
  game: string;
  groups: MatchGroup[];  // outer = sides/teams, inner MatchGroup.players = teammates
  config: MatchConfig;
}

export type IntegrityPlatform = 'android' | 'ios';

/** Stored per tenant per platform — upsert only, one row per (tenant_id, platform) */
export interface TenantIntegrity {
  tenantId:   string;
  platform:   IntegrityPlatform;
  /** Android: { packageName, googleCloudProjectNumber } | iOS: { bundleId, teamId } */
  credential: Record<string, string>;
}

export interface SessionTokenPayload {
  sessionId:  string;
  tenantId:   string;
  game:       GameType;
  mode:       SessionMode;
  matchType:  MatchType;
  roomCode?:  string;
  /** Full roster at time of issue — context for the client UI (names, elo, etc). */
  players:    SessionPlayer[];
  /**
   * The ONE player this specific token authenticates as. Every player in a
   * match gets their own token with their own playerId — never a token
   * shared across players. See src/lib/socket/session-auth.ts.
   */
  playerId:   string;
  /**
   * 'spectator' on tokens minted by POST /v1/rooms/:roomId/spectate; absent
   * on every player token. A spectator token's playerId is a throwaway id
   * that never matches a seat, and its socket may only send game:spectate /
   * game:spectate:leave (enforced once, at the handshake — see
   * src/lib/socket/session-auth.ts).
   */
  role?:      'spectator';
  /**
   * Optional, tenant-requested matchmaking config for this session —
   * already resolved and platform-bounds-clamped at mint time (see
   * resolveMatchConfig in shared/game-configs.ts), never a raw,
   * unvalidated tenant value. Undefined for the vast majority of
   * sessions (anything not explicitly customized via POST
   * /api/v1/sessions' matchConfig field) — server-side matchmaking
   * falls back to the platform default (getMatchConfig) when absent.
   */
  matchConfig?: MatchConfig;
  /**
   * Optional, tenant-requested AFK timeout override for this session —
   * already resolved and platform-bounds-clamped at mint time (see
   * resolveAfkConfig in shared/game-configs.ts). Undefined for the
   * vast majority of sessions — server-side AFK timing falls back to
   * each game's own default (getAfkConfig) when absent.
   */
  afkConfig?: AfkConfig;
  /**
   * Optional, tenant-requested GAME-SPECIFIC rules override — e.g.
   * archery's targetDistance/minPower/maxPower/maxWindSpeed/rings (see
   * archery/rules.ts's own ArcheryRulesOverride + resolveArcheryRules).
   * Deliberately opaque here, unlike matchConfig/afkConfig above —
   * those are genuinely cross-game shapes with one shared meaning;
   * game rules are NOT (a ludo rules override and an archery rules
   * override have nothing in common), so gaas/types.ts doesn't try to
   * model every game's own rules shape. Each game validates and
   * resolves its own contents from this at the moment it actually
   * builds a room — see how archery/socket-handlers.ts does it for the
   * reference pattern.
   */
  gameRules?: Record<string, unknown>;
  iat:        number;
  exp:        number;
}