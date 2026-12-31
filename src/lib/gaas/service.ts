import { randomBytes, createHmac } from 'crypto';
import { config } from '@/lib/config';
import jwt from 'jsonwebtoken';
import { v4 as uuid } from 'uuid';
import { supabase } from './db';
import { GAAS_JWT_SECRET } from './secrets';
import { matchApiKey, getOwnerTenant, ensureOwnerRow } from './owner';
import type {
  Tenant, GameSession, GameResult, SessionPlayer,
  GameType, SessionMode, MatchType, KeyType, SessionTokenPayload, MatchConfig, AfkConfig
} from './types';
import { GAME_TABLE } from './types';

const JWT_SECRET = GAAS_JWT_SECRET;
export const SESSION_TTL = 60 * 5;

/** 6-char uppercase room code for private matches */
function generateRoomCode(): string {
  return randomBytes(3).toString('hex').toUpperCase(); // e.g. "A3F9C1"
}

/** Anonymous player for training sessions — random adjective+noun style */
const ADJECTIVES = ['Swift','Bold','Calm','Dark','Keen','Wild','Wise','Brave','Sly','Grim'];
const NOUNS      = ['Fox','Wolf','Bear','Hawk','Lion','Crow','Lynx','Viper','Shark','Eagle'];
function generateAnonPlayer(): SessionPlayer {
  const adj  = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
  const noun = NOUNS[Math.floor(Math.random() * NOUNS.length)];
  const num  = Math.floor(Math.random() * 9000) + 1000;
  return { id: `anon_${uuid().slice(0, 8)}`, displayName: `${adj}${noun}${num}` };
}

// ─── Owner (single-tenant) ────────────────────────────────────────────────────
// This build serves exactly one owner. Identity, API keys, webhook and
// allowed origins all come from env — see ./owner.ts. The `tenants` table
// still holds one row (auto-upserted on first request) purely so the
// tenant_id foreign keys on sessions/bots/etc. keep working.

/** Resolve the owner + key type from an API key (live or test), or null. */
export async function getTenantByApiKey(
  apiKey: string
): Promise<{ tenant: Tenant; keyType: KeyType } | null> {
  const keyType = matchApiKey(apiKey);
  if (!keyType) return null;
  await ensureOwnerRow();
  return { tenant: getOwnerTenant(), keyType };
}

/** Only the owner exists. Any other id resolves to null. */
export async function getTenantById(id: string): Promise<Tenant | null> {
  if (id !== getOwnerTenant().id) return null;
  return getOwnerTenant();
}

// ─── Origin Validation ────────────────────────────────────────────────────────

export function isOriginAllowed(tenant: Tenant, origin: string | null): boolean {
  if (!origin) return false;
  if (tenant.allowedOrigins.length === 0) return false;
  return tenant.allowedOrigins.some(allowed => {
    if (allowed === '*') return true;
    try { return new URL(origin).hostname === new URL(allowed).hostname; }
    catch { return false; }
  });
}

// ─── Test Session Store (in-memory, never persisted) ─────────────────────────
// Uses a global singleton so the API route and socket server share the same Map
// across Next.js module boundaries (each context gets its own module instance).

const g = globalThis as any;
if (!g.__bgTestSessions) g.__bgTestSessions = new Map<string, GameSession>();
const testSessions: Map<string, GameSession> = g.__bgTestSessions;

// ─── Session ──────────────────────────────────────────────────────────────────

function rowToSession(row: any, game: GameType): GameSession {
  return {
    id:        row.id,
    tenantId:  row.tenant_id,
    game,
    mode:      row.mode,
    matchType: row.match_type,
    roomCode:  row.room_code ?? undefined,
    players:   row.players,
    status:    row.status,
    result:    row.result ?? null,
    createdAt: new Date(row.created_at),
    endedAt:   row.ended_at ? new Date(row.ended_at) : null,
  };
}

/**
 * Mint a session token scoped to exactly ONE player.
 *
 * `roster` is the full player list (for client-side display — names, elo,
 * etc) but `playerId` is the only id this token actually vouches for.
 * Shared by createSession() and the /join route so there is one place that
 * signs session tokens, not two copies of the same jwt.sign() call.
 */
export function mintSessionToken(args: {
  sessionId: string;
  tenantId: string;
  game: GameType;
  mode: SessionMode;
  matchType: MatchType;
  roomCode?: string;
  roster: SessionPlayer[];
  playerId: string;
  role?: 'spectator';
  matchConfig?: MatchConfig;
  afkConfig?: AfkConfig;
  gameRules?: Record<string, unknown>;
}): string {
  // 🐛 Real fix, not just a stated intent: the roster used to be passed
  // straight through unmodified. That was harmless while SessionPlayer
  // only had id/displayName/bot fields, but now that it also carries
  // socketId/connectedAt/disconnectedAt (mutable, time-varying
  // connection history), embedding those raw would freeze whatever
  // they happened to be AT MINT TIME into an immutable token forever —
  // always undefined today (a player hasn't connected yet when their
  // token is minted), but wrong the moment any future code path ever
  // re-mints a token for an already-connected player. Stripped here,
  // explicitly, rather than trusted to stay accidentally-safe.
  const tokenRoster = args.roster.map(({ id, displayName, rating, isBot, difficulty, botType }) => ({ id, displayName, rating, isBot, difficulty, botType }));

  const payload: Omit<SessionTokenPayload, 'iat' | 'exp'> = {
    sessionId: args.sessionId,
    tenantId:  args.tenantId,
    game:      args.game,
    mode:      args.mode,
    matchType: args.matchType,
    roomCode:  args.roomCode,
    players:   tokenRoster,
    playerId:  args.playerId,
    matchConfig: args.matchConfig,
    afkConfig: args.afkConfig,
    gameRules: args.gameRules,
    role:      args.role,
  };
  return jwt.sign(payload, JWT_SECRET, { expiresIn: SESSION_TTL });
}

export async function createSession(
  tenant: Tenant,
  game: GameType,
  players: SessionPlayer[],
  mode: SessionMode,
  matchType: MatchType = 'matchmaking',
  keyType: KeyType = 'live',
  matchConfig?: MatchConfig,
  afkConfig?: AfkConfig,
  gameRules?: Record<string, unknown>,
): Promise<{ session: GameSession; tokens: Record<string, string> }> {
  const id = uuid();

  const resolvedPlayers: SessionPlayer[] = mode === 'training'
    ? players.map(() => generateAnonPlayer())
    : players;

  const roomCode = matchType === 'private' || matchType === 'hosted' ? generateRoomCode() : undefined;

  const session: GameSession = {
    id, tenantId: tenant.id, game, mode, matchType, roomCode,
    players: resolvedPlayers, status: 'pending', result: null,
    createdAt: new Date(), endedAt: null,
  };

  if (keyType === 'test' || !config.DB_SESSIONS) {
    testSessions.set(id, session);
  } else {
    const { error } = await supabase.from(GAME_TABLE[game]).insert({
      id, tenant_id: tenant.id, mode, match_type: matchType,
      room_code: roomCode ?? null, players: resolvedPlayers, status: 'pending',
    });
    if (error) throw error;
    if (config.DB_USAGE) {
      await supabase.from('usage_events').insert({ tenant_id: tenant.id, session_id: id, game, mode });
    }
  }

  // One token per player — never one shared token listing everyone. A
  // token only ever vouches for the single playerId it was minted for.
  const tokens: Record<string, string> = {};
  for (const p of resolvedPlayers) {
    tokens[p.id] = mintSessionToken({
      sessionId: id, tenantId: tenant.id, game, mode, matchType, roomCode,
      roster: resolvedPlayers, playerId: p.id, matchConfig, afkConfig, gameRules,
    });
  }
  return { session, tokens };
}

export async function getSessionById(id: string, game: GameType): Promise<GameSession | null> {
  if (testSessions.has(id)) return testSessions.get(id)!;
  if (!config.DB_SESSIONS) return null;
  const { data } = await supabase.from(GAME_TABLE[game]).select('*').eq('id', id).single();
  return data ? rowToSession(data, game) : null;
}

/**
 * 🔌 Records a connect/reconnect/disconnect event for one player within
 * a session's roster — read-modify-write, since `players` is stored as
 * one JSONB array, not individual rows (no way to update a single
 * player inside it via a plain column update). Called from two
 * genuinely separate places (deliberately, not duplicated by mistake):
 *   1. GroupMatchmaker's registerConnection/unregisterConnection — the
 *      MATCHMAKING-phase connection, before a room even exists.
 *   2. GameStateManager's handleDisconnect/handleReconnect — the
 *      IN-GAME connection, once a real match is already running.
 * Both write into this SAME session record, so a tenant gets one
 * unified history regardless of which phase a player was in when they
 * connected or vanished, instead of two disconnected signals.
 * 📥 Takes: sessionId, game (to resolve the right table), playerId
 *   (which roster entry to update), and a partial update — only the
 *   fields actually being set need to be passed; existing fields on
 *   that player are preserved, not wiped.
 * 📤 Returns: nothing. Failures are logged, not thrown — a missed
 *   connection-history write should never be able to break an actual
 *   game connection or disconnect flow.
 */
export async function updatePlayerConnectionInfo(
  sessionId: string,
  game: GameType,
  playerId: string,
  update: { socketId?: string; connectedAt?: number; disconnectedAt?: number },
): Promise<void> {
  try {
    if (testSessions.has(sessionId)) {
      const session = testSessions.get(sessionId)!;
      const player = session.players.find(p => p.id === playerId);
      if (player) Object.assign(player, update);
      return;
    }
    if (!config.DB_SESSIONS) return;

    const { data } = await supabase.from(GAME_TABLE[game]).select('players').eq('id', sessionId).single();
    if (!data?.players) return;
    const players: SessionPlayer[] = data.players;
    const player = players.find(p => p.id === playerId);
    if (!player) return;
    Object.assign(player, update);

    const { error } = await supabase.from(GAME_TABLE[game]).update({ players }).eq('id', sessionId);
    if (error) throw error;
  } catch (err) {
    console.error(`[updatePlayerConnectionInfo] failed for session=${sessionId} player=${playerId}:`, err);
  }
}

export async function getPrivateSessionByRoomCode(
  roomCode: string,
  game: GameType,
  tenantId: string
): Promise<GameSession | null> {
  const code = roomCode.toUpperCase();
  // Check in-memory test sessions first
  for (const s of testSessions.values()) {
    if (s.roomCode === code && s.tenantId === tenantId && (s.matchType === 'private' || s.matchType === 'hosted') && s.status === 'pending')
      return s;
  }
  const { data } = await supabase
    .from(GAME_TABLE[game])
    .select('*')
    .eq('room_code', code)
    .eq('tenant_id', tenantId)
    .in('match_type', ['private', 'hosted'])
    .eq('status', 'pending')
    .single();
  return data ? rowToSession(data, game) : null;
}

export async function activateSession(sessionId: string, game: GameType): Promise<void> {
  if (testSessions.has(sessionId)) {
    const s = testSessions.get(sessionId)!;
    if (s.status !== 'pending') return;
    s.status = 'active';
    return;
  }
  const { data, error } = await supabase.from(GAME_TABLE[game])
    .update({ status: 'active' })
    .eq('id', sessionId)
    .eq('status', 'pending')
    .select();

  if (error) throw error;

  if (data && data.length > 0) {
    import('./events').then(({ dispatchWebhook }) =>
      dispatchWebhook({ sessionId, game, event: 'session.started' })
    ).catch(() => {});
  }
}

export async function endSession(sessionId: string, game: GameType, result: GameResult): Promise<void> {
  if (testSessions.has(sessionId)) {
    const s = testSessions.get(sessionId)!;
    s.status  = 'ended';
    s.result  = result;
    s.endedAt = new Date();
    // Keep in memory briefly so the client can read the result, then evict
    setTimeout(() => testSessions.delete(sessionId), 60_000);
    return;
  }

  const extra: any = {};
  if (game === 'chess' && result.pgn) extra.pgn = result.pgn;

  const { error } = await supabase.from(GAME_TABLE[game]).update({
    status: 'ended', result, ended_at: new Date().toISOString(), ...extra,
  }).eq('id', sessionId);

  if (error) {
    console.error(`[endSession] failed to end session ${sessionId} (${game}):`, error);
    throw error;
  }
}

/**
 * Mint a token that lets its holder WATCH a match, never play it. Scoped to
 * one session (the same sessionId game:spectate checks against the room's),
 * with a throwaway playerId that can't collide with — or claim — any seat,
 * and role 'spectator' so the socket layer restricts it to the two spectate
 * events. Same short lifetime as a player token: the tenant mints one when a
 * viewer opens a stream, and mints another if that viewer reconnects later.
 */
export function mintSpectatorToken(args: {
  sessionId: string;
  tenantId: string;
  game: GameType;
  mode: SessionMode;
  matchType: MatchType;
}): string {
  return mintSessionToken({ ...args, roster: [], playerId: `spectator_${uuid()}`, role: 'spectator' });
}

export function verifySessionToken(token: string): SessionTokenPayload | null {
  try { return jwt.verify(token, JWT_SECRET) as SessionTokenPayload; }
  catch { return null; }
}

// Same signature check as verifySessionToken, but tolerates an expired
// `exp` claim. Used by /api/v1/sessions/validate, which is legitimately
// polled after a session token has expired but the match itself is still
// live or has since ended — the caller only needs sessionId/game to look
// up status, not proof of a still-valid auth window. Still rejects a bad
// or forged signature.
export function verifySessionTokenAllowExpired(token: string): SessionTokenPayload | null {
  try { return jwt.verify(token, JWT_SECRET, { ignoreExpiration: true }) as SessionTokenPayload; }
  catch { return null; }
}


// ─── Tenant Isolation ─────────────────────────────────────────────────────────

/**
 * Matchmaking must respect tenant isolation:
 * - live:     only match players from the same tenant
 * - test:     only match players from the same tenant (no cross-tenant)
 * - training: cross-tenant pool — anyone can match anyone
 *
 * This is enforced in the GameStateManager by tagging each queue entry
 * with { tenantId, mode } and filtering accordingly.
 */
export function canPlayersMatch(
  a: { tenantId: string; mode: SessionMode },
  b: { tenantId: string; mode: SessionMode }
): boolean {
  if (a.mode !== b.mode) return false;                        // modes must match
  if (a.mode === 'training') return true;                     // training: cross-tenant OK
  return a.tenantId === b.tenantId;                           // live/test: same tenant only
}

// ─── Webhook (live mode only) ─────────────────────────────────────────────────

export function signWebhookPayload(secret: string, payload: string): string {
  return 'sha256=' + createHmac('sha256', secret).update(payload).digest('hex');
}

/**
 * v2 signature — binds the signature to a timestamp, so a captured
 * request can't be replayed indefinitely (v1's `signWebhookPayload`
 * signs only the raw body, with no time bound at all). Sent as a
 * SEPARATE header (X-BetaGamer-Signature-V2) alongside the unchanged v1
 * one, never replacing it — any existing verification code keeps
 * working untouched; a tenant opts into replay protection by checking
 * the new header instead, on their own schedule.
 */
export function signWebhookPayloadV2(secret: string, timestamp: number, payload: string): string {
  return 'sha256=' + createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex');
}

/**
 * Re-sends an already-recorded delivery's exact stored payload, under the
 * SAME deliveryId — used by POST /v1/webhooks/deliveries/:id/redeliver.
 * Deliberately bypasses signWebhookPayload's normal "build a fresh
 * envelope" path: the payload (and therefore deliveryId) must stay byte-
 * identical to what was originally recorded, so a tenant's own
 * idempotency keying on deliveryId still dedupes a manual redeliver
 * against the original attempt.
 */
export async function redeliverWebhook(tenant: Tenant, deliveryId: string, payload: string): Promise<{ ok: boolean; status?: number }> {
  const signature   = signWebhookPayload(tenant.webhookSecret, payload);
  const timestamp   = Math.floor(Date.now() / 1000);
  const signatureV2 = signWebhookPayloadV2(tenant.webhookSecret, timestamp, payload);
  const timeout     = parseInt(process.env.GAAS_WEBHOOK_TIMEOUT_MS || '5000');

  try {
    const ctrl = new AbortController();
    const t    = setTimeout(() => ctrl.abort(), timeout);
    const res  = await fetch(tenant.webhookUrl!, {
      method: 'POST',
      headers: {
        'Content-Type':             'application/json',
        'X-BetaGamer-Signature':    signature,
        'X-BetaGamer-Timestamp':    String(timestamp),
        'X-BetaGamer-Signature-V2': signatureV2,
        'X-BetaGamer-Delivery':     deliveryId,
        'X-BetaGamer-Redelivery':   'true',
      },
      body: payload, signal: ctrl.signal,
    });
    clearTimeout(t);
    await supabase.from('webhook_deliveries').update({
      status: res.ok ? 'delivered' : 'failed', last_attempt: new Date().toISOString(),
    }).eq('id', deliveryId);
    return { ok: res.ok, status: res.status };
  } catch {
    await supabase.from('webhook_deliveries').update({
      status: 'failed', last_attempt: new Date().toISOString(),
    }).eq('id', deliveryId);
    return { ok: false };
  }
}

export async function deliverWebhook(
  tenant: Tenant,
  game: GameType,
  event: string,
  data: object
): Promise<void> {
  if (!tenant.webhookUrl) return;
  if (!config.WEBHOOK_DELIVERY) return;

  const deliveryId = uuid();
  const payload    = JSON.stringify({ event, deliveryId, data });
  const signature  = signWebhookPayload(tenant.webhookSecret, payload);

  if (config.DB_WEBHOOKS) await supabase.from('webhook_deliveries').insert({
    id:         deliveryId,
    tenant_id:  tenant.id,
    session_id: (data as any).sessionId || '',
    game,
    event,
    payload,
    status:     'pending',
  });

  const timeout    = parseInt(process.env.GAAS_WEBHOOK_TIMEOUT_MS || '5000');
  // Widened from the original 3 attempts/~7s — too thin a recovery window
  // once real money is tied to these events (a tenant endpoint blipping
  // for 30s used to mean the event was gone for good). Capped exponential
  // backoff, ~10 minutes total by default: 2s,4s,8s,16s,32s,64s,128s.
  const maxAttempts = parseInt(process.env.GAAS_WEBHOOK_MAX_ATTEMPTS || '7');

  const attempt = async (n: number) => {
    const timestamp   = Math.floor(Date.now() / 1000);
    const signatureV2 = signWebhookPayloadV2(tenant.webhookSecret, timestamp, payload);
    try {
      const ctrl = new AbortController();
      const t    = setTimeout(() => ctrl.abort(), timeout);
      const res  = await fetch(tenant.webhookUrl!, {
        method: 'POST',
        headers: {
          'Content-Type':             'application/json',
          'X-BetaGamer-Signature':    signature,
          'X-BetaGamer-Timestamp':    String(timestamp),
          'X-BetaGamer-Signature-V2': signatureV2,
          'X-BetaGamer-Event':        event,
          'X-BetaGamer-Delivery':     deliveryId,
        },
        body: payload, signal: ctrl.signal,
      });
      clearTimeout(t);

      await supabase.from('webhook_deliveries').update({
        status: res.ok ? 'delivered' : 'failed',
        attempts: n, last_attempt: new Date().toISOString(),
      }).eq('id', deliveryId);

      if (!res.ok && n < maxAttempts) setTimeout(() => attempt(n + 1), 1000 * 2 ** n);
    } catch {
      await supabase.from('webhook_deliveries').update({
        status: 'failed', attempts: n, last_attempt: new Date().toISOString(),
      }).eq('id', deliveryId);
      if (n < maxAttempts) setTimeout(() => attempt(n + 1), 1000 * 2 ** n);
    }
  };

  attempt(1);
}

// ─── Webhook deliveries — tenant-facing read/replay ────────────────────────
//
// Everything below reads/writes the SAME webhook_deliveries table
// deliverWebhook already populates — no schema change. Exists because
// retries give up after a bounded window with no other way for a tenant
// to recover a delivery it missed (e.g. its endpoint was down during a
// brief outage) — not acceptable once real money depends on these events
// actually being seen.

export interface WebhookDeliveryRow {
  id:          string;
  tenantId:    string;
  sessionId:   string;
  game:        string;
  event:       string;
  payload:     string;
  status:      'pending' | 'delivered' | 'failed';
  attempts:    number;
  lastAttempt: string | null;
  createdAt:   string;
}

function rowToDelivery(row: any): WebhookDeliveryRow {
  return {
    id: row.id, tenantId: row.tenant_id, sessionId: row.session_id,
    game: row.game, event: row.event, payload: row.payload,
    status: row.status, attempts: row.attempts,
    lastAttempt: row.last_attempt, createdAt: row.created_at,
  };
}

/**
 * Tenant-scoped, cursor-paginated (on created_at, newest first — same
 * direction a tenant reconciling "what did I just miss" would want).
 * `before` is an ISO timestamp from a previous page's last row.
 */
export async function listWebhookDeliveries(
  tenantId: string,
  filters: { sessionId?: string; event?: string; status?: string; before?: string; limit?: number } = {}
): Promise<WebhookDeliveryRow[]> {
  let q = supabase.from('webhook_deliveries').select('*').eq('tenant_id', tenantId);
  if (filters.sessionId) q = q.eq('session_id', filters.sessionId);
  if (filters.event)     q = q.eq('event', filters.event);
  if (filters.status)    q = q.eq('status', filters.status);
  if (filters.before)    q = q.lt('created_at', filters.before);

  const limit = Math.min(Math.max(filters.limit ?? 25, 1), 100);
  const { data, error } = await q.order('created_at', { ascending: false }).limit(limit);
  if (error) throw error;
  return (data ?? []).map(rowToDelivery);
}

/** Tenant-ownership-checked single lookup, for the redeliver endpoint. */
export async function getWebhookDeliveryForTenant(tenantId: string, deliveryId: string): Promise<WebhookDeliveryRow | null> {
  const { data } = await supabase.from('webhook_deliveries')
    .select('*').eq('id', deliveryId).eq('tenant_id', tenantId).single();
  return data ? rowToDelivery(data) : null;
}