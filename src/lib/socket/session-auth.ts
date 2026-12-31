import { timingSafeEqual } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { Namespace, Socket } from 'socket.io';
import { verifySessionToken } from '@/lib/gaas/service';
import { BOT_SERVICE_SECRET } from '@/lib/gaas/secrets';
import { cleanRating } from '@/lib/gaas/players';
import type { SessionTokenPayload, MatchConfig, AfkConfig } from '@/lib/gaas/types';

/**
 * Everything the rest of the socket layer is allowed to trust about a
 * connection. Populated once, at handshake, from a verified JWT — never
 * from anything the client sends on individual events afterward.
 */
export interface VerifiedSession {
  sessionId:  string;
  tenantId:   string;
  game:       string;
  mode:       string;
  matchType:  string;
  roomCode?:  string;
  /** The ONE player id this token was minted for — never a shared roster. */
  playerId:   string;
  /**
   * The name to show for this player, from the verified token (the tenant sent it when it created the session). Undefined when the token
   * has none: callers then fall back to the id, as they always did. Games register a connection under `displayName ?? playerId`.
   */
  displayName?: string;
  /** This player's rating in this game, from the verified token (the tenant sent it). Undefined when the token has none. */
  rating?: number;
  /**
   * 'spectator' for tokens minted by POST /v1/rooms/:roomId/spectate, else
   * 'player'. Set from the verified token, like everything else here — never
   * from anything the client sends.
   */
  role:       'player' | 'spectator';
  /** Resolved, platform-bounds-clamped tenant matchmaking config, if the
   *  session was created with one — see SessionTokenPayload.matchConfig
   *  in gaas/types.ts for the full explanation. Undefined for most
   *  sessions; callers should fall back to getMatchConfig(game). */
  matchConfig?: MatchConfig;
  /** Same idea as matchConfig above, for AFK turn-timeout instead of
   *  matchmaking shape — see SessionTokenPayload.afkConfig in
   *  gaas/types.ts. Undefined for most sessions and any game without
   *  an AFK config registered; callers should fall back to
   *  getAfkConfig(game). */
  afkConfig?: AfkConfig;
  /** Same idea as matchConfig/afkConfig above, for game-specific rules
   *  instead of matchmaking/timing — see SessionTokenPayload.gameRules
   *  in gaas/types.ts for why this stays opaque here (not a shared
   *  cross-game shape). Each game resolves its own contents from this
   *  at room-creation time. */
  gameRules?: Record<string, unknown>;
  /**
   * Set ONLY when this connection presented a valid BOT_SERVICE_SECRET
   * over the handshake (see the botSecret check below) — completely
   * separate from the JWT/roster path above. A normal player token never
   * sets these, regardless of anything in `players`/SessionPlayer.
   * difficulty/elo are self-declared by the bot service, trusted because
   * they only reach here after the secret check passes.
   */
  isBot?: boolean;
  difficulty?: 'easy' | 'medium' | 'hard';
  elo?: number;
}

const VALID_BOT_DIFFICULTIES = new Set(['easy', 'medium', 'hard']);

/** The only events a spectator-role socket may send. See attachSessionAuth. */
const SPECTATOR_EVENTS = new Set(['game:spectate', 'game:spectate:leave', 'net:ping']);

/**
 * The error a refused handshake carries. `data.code` tells the client WHY, so it knows what to do about it: TOKEN_EXPIRED means
 * the token was fine but old — its holder can get a fresh one from their own server and try again; TOKEN_INVALID means it never
 * was good (retrying with it is pointless). The code is only a hint for the client: the token was already refused above, and
 * getting a fresh one needs the tenant's own login and API key.
 */
export function tokenRejection(token: string): Error {
  const err = new Error('unauthorized: invalid or expired session token') as Error & { data?: { code: 'TOKEN_EXPIRED' | 'TOKEN_INVALID' } };
  const claims = jwt.decode(token) as { exp?: number } | null;
  const expired = !!claims && typeof claims.exp === 'number' && claims.exp * 1000 <= Date.now();
  err.data = { code: expired ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID' };
  return err;
}

/** Constant-time string compare, guarded against timingSafeEqual's own length requirement. */
function secretsMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

/**
 * Socket.IO's own `Socket` class already declares `data: SocketData`, where
 * `SocketData` is a generic type parameter (defaults to `any`) tied to how
 * the `Server`/`Namespace` instances were constructed. Re-declaring `data`
 * via `declare module 'socket.io' { interface Socket { data: {...} } }`
 * looks like the natural way to add a typed field, but TS requires merged
 * interface members to share the exact same type — a generic parameter and
 * a concrete object type don't match, which is TS2717 ("Subsequent
 * property declarations must have the same type").
 *
 * Rather than re-typing the whole Server/Namespace/Socket chain across the
 * codebase (the "correct" socket.io-generics fix, but a much bigger
 * change), this file keeps `Socket.data` as the untyped `any` it already
 * defaults to, and exposes `requireSession()` / `isAuthorizedPlayer()` as
 * the one typed way to read it. Call sites should go through those two
 * functions instead of touching `socket.data.session` directly.
 */
type SessionSocketData = {
  session?: VerifiedSession;
  [key: string]: unknown;
};

/**
 * Attach to a game namespace BEFORE `namespace.on('connection', ...)`.
 * Runs during the Socket.IO handshake, before any game event can fire.
 *
 * SDK already sends `auth: { token }` (see BetaGamerProvider.tsx) — this
 * was simply never read server-side. That's the entire gap being closed.
 */
export function attachSessionAuth(namespace: Namespace): void {
  namespace.use((socket: Socket, next) => {
    // Temporary diagnostic logging — remove once the fight-arena
    // "stuck on connecting, totally silent on both ends" report is
    // resolved. Confirms whether the middleware is even being reached
    // at all, and if so, exactly which check (if any) is rejecting it —
    // silence on both sides with no connect_error is the one symptom
    // that's hard to explain without this, since every branch below
    // already calls next() synchronously either way.
    console.log(`[session-auth] middleware invoked for namespace=${namespace.name} socketId=${socket.id}`);

    const token = socket.handshake.auth?.token;

    if (!token || typeof token !== 'string') {
      console.log(`[session-auth] REJECT: missing/invalid token type (${typeof token})`);
      next(new Error('unauthorized: missing session token'));
      return;
    }

    const payload = verifySessionToken(token) as SessionTokenPayload | null;
    if (!payload) {
      console.log(`[session-auth] REJECT: verifySessionToken returned null (invalid/expired)`);
      next(tokenRejection(token));
      return;
    }

    // Namespace is '/chess', '/tictactoe', etc. — confirm the token was
    // actually issued for the game this socket is connecting to. Without
    // this, a token minted for tictactoe could be replayed against chess.
    const namespaceGame = namespace.name.replace(/^\//, '');
    if (payload.game !== namespaceGame) {
      console.log(`[session-auth] REJECT: token game="${payload.game}" !== namespace="${namespaceGame}"`);
      next(new Error('unauthorized: token issued for a different game'));
      return;
    }

    // Every token is minted for exactly one player (see mintSessionToken in
    // gaas/service.ts). A token missing that claim is either forged or was
    // issued by pre-fix code — reject it rather than guessing.
    if (!payload.playerId) {
      console.log(`[session-auth] REJECT: token missing playerId claim`);
      next(new Error('unauthorized: token missing playerId claim'));
      return;
    }

    // ── Bot identification (optional, secret-gated) ────────────────────────
    // Entirely separate from the token/roster fields above — see
    // BOT_SERVICE_SECRET's own comment in gaas/secrets.ts for why. A normal
    // player connection never sends botSecret, so this is a no-op for them.
    let isBot = false;
    let difficulty: 'easy' | 'medium' | 'hard' | undefined;
    let elo: number | undefined;

    const botSecret = socket.handshake.auth?.botSecret;
    if (BOT_SERVICE_SECRET && typeof botSecret === 'string' && secretsMatch(botSecret, BOT_SERVICE_SECRET)) {
      isBot = true;
      const declaredDifficulty = socket.handshake.auth?.botDifficulty;
      if (typeof declaredDifficulty === 'string' && VALID_BOT_DIFFICULTIES.has(declaredDifficulty)) {
        difficulty = declaredDifficulty as 'easy' | 'medium' | 'hard';
      }
      const declaredElo = socket.handshake.auth?.botElo;
      if (typeof declaredElo === 'number' && Number.isFinite(declaredElo)) {
        elo = declaredElo;
      }
      console.log(`[session-auth] bot identified via shared secret: playerId=${payload.playerId} difficulty=${difficulty ?? '(none)'}`);
    }

    (socket.data as SessionSocketData).session = {
      sessionId: payload.sessionId,
      tenantId:  payload.tenantId,
      game:      payload.game,
      mode:      payload.mode,
      matchType: payload.matchType,
      roomCode:  payload.roomCode,
      playerId:  payload.playerId,
      displayName: displayNameFromRoster(payload.players, payload.playerId),
      rating: ratingFromRoster(payload.players, payload.playerId),
      matchConfig: payload.matchConfig,
      afkConfig: payload.afkConfig,
      gameRules: payload.gameRules,
      role: payload.role === 'spectator' ? 'spectator' : 'player',
      isBot, difficulty, elo,
    };

    // A spectator token is read-only. Everything else a socket can do — queue for a
    // match, move, resign, offer or accept a draw — is dropped here, once, for every
    // game, rather than trusting each handler to remember to check the role.
    if (payload.role === 'spectator') {
      socket.use(([event], nextPacket) => {
        if (SPECTATOR_EVENTS.has(event)) { nextPacket(); return; }
        // Not calling nextPacket() drops the packet: no game handler ever sees it.
        socket.emit('error', { message: 'Spectators cannot send this event', event });
      });
    }

    // Connection check for every game (players and spectators alike): the client sends net:ping with an ack callback and
    // times the round trip. It touches no game state, so it needs no seat and no room.
    socket.on('net:ping', (ack?: unknown) => { if (typeof ack === 'function') ack(); });

    console.log(`[session-auth] ACCEPT: playerId=${payload.playerId} game=${payload.game}`);
    next();
  });
}

/**
 * Call this before trusting a client-supplied playerId anywhere (move,
 * resign, matchmaking join, etc). Confirms the id matches the ONE player
 * this socket's signed token was minted for — a straight equality check,
 * not membership in a shared roster. A socket holding player A's token can
 * no longer pass this check for player B's id, even in the same match.
 *
 * Still worth pairing with the per-room `player.socketId === socket.id`
 * check (chess/handlers/game-move.ts) as defense in depth against a token
 * being copied to a second connection — but this check alone now proves
 * "this connection IS this player", not just "knows of this player".
 */
export function isAuthorizedPlayer(socket: Socket, playerId: string): boolean {
  const session = requireSession(socket);
  return !!session && session.role === 'player' && session.playerId === playerId;
}

/**
 * For events that name a player in their payload (join a queue, leave it, create or join a room): true only when the
 * claimed id is this socket's OWN player id. Otherwise it answers the socket with the standard error and returns false,
 * so the caller just does `if (!requireOwnPlayerId(socket, data.playerId)) return;`.
 *
 * Without this, any socket holding any valid token could queue, dequeue or take a seat under someone else's id. Callers that
 * treat the id as optional check it only when one was sent (`data.playerId && !requireOwnPlayerId(...)`).
 */
export function requireOwnPlayerId(socket: Socket, claimed: unknown): boolean {
  const id = typeof claimed === 'number' ? String(claimed) : claimed;
  if (typeof id === 'string' && id && isAuthorizedPlayer(socket, id)) return true;
  socket.emit('error', { message: 'playerId not recognized for this session', code: 'PLAYER_NOT_IN_SESSION' });
  return false;
}

/**
 * This player's own display name out of the token's player list, or undefined. Only this player's entry is read (a token never speaks for
 * another seat), and a blank name counts as no name.
 */
export function displayNameFromRoster(players: unknown, playerId: string): string | undefined {
  if (!Array.isArray(players)) return undefined;
  const me = players.find((p) => p && typeof p === 'object' && (p as { id?: unknown }).id === playerId) as { displayName?: unknown } | undefined;
  const name = typeof me?.displayName === 'string' ? me.displayName.trim() : '';
  return name ? name.slice(0, 60) : undefined;
}

/** This player's own rating out of the token's player list: a whole number from 0 to 5000, or undefined. */
export function ratingFromRoster(players: unknown, playerId: string): number | undefined {
  if (!Array.isArray(players)) return undefined;
  const me = players.find((p) => p && typeof p === 'object' && (p as { id?: unknown }).id === playerId) as { rating?: unknown } | undefined;
  return cleanRating(me?.rating);
}

export function requireSession(socket: Socket): VerifiedSession | null {
  return (socket.data as SessionSocketData).session ?? null;
}