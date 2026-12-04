/**
 * Reads the claims out of a session token so the page knows WHAT to do (queue, host a room, join a room,
 * wait for a hosted match, spectate). This is routing information only:
 *
 *   - The signature is NOT checked here and cannot be (the secret is server-side). The socket handshake
 *     verifies the token (see attachSessionAuth), so a forged token just gets refused there.
 *   - Nothing in here grants anything. A token that lies about its role still cannot do more than the
 *     server lets its real claims do.
 */

export type MatchTypeClaim = 'matchmaking' | 'private' | 'bot' | 'hosted';

export interface TokenPlayer {
  id: string;
  displayName?: string;
  isBot?: boolean;
}

export interface TokenClaims {
  sessionId: string;
  game: string;
  mode: string;
  matchType: string;
  roomCode?: string;
  /** The ONE player this token was minted for. */
  playerId: string;
  role: 'player' | 'spectator';
  /** Roster at the time the token was minted (names for display). */
  players: TokenPlayer[];
  /** Expiry, seconds since epoch. Informational: the server decides whether the token is still good. */
  exp?: number;
}

export type TokenProblem = 'malformed' | 'wrong_game' | 'missing_player';

export type DecodeResult = { ok: true; claims: TokenClaims } | { ok: false; problem: TokenProblem };

function decodeBase64Url(segment: string): string {
  const b64 = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes); // display names can be non-ASCII
}

export function decodeToken(raw: string): DecodeResult {
  const token = typeof raw === 'string' ? raw.trim() : '';
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((p) => p.length === 0)) return { ok: false, problem: 'malformed' };

  let payload: unknown;
  try {
    payload = JSON.parse(decodeBase64Url(parts[1]));
  } catch {
    return { ok: false, problem: 'malformed' };
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return { ok: false, problem: 'malformed' };

  const p = payload as Record<string, unknown>;
  if (typeof p.sessionId !== 'string' || typeof p.game !== 'string') return { ok: false, problem: 'malformed' };
  if (p.game !== 'tictactoe') return { ok: false, problem: 'wrong_game' };
  if (typeof p.playerId !== 'string' || p.playerId === '') return { ok: false, problem: 'missing_player' };

  const players: TokenPlayer[] = Array.isArray(p.players)
    ? p.players
        .filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null && typeof (x as { id?: unknown }).id === 'string')
        .map((x) => ({
          id: x.id as string,
          displayName: typeof x.displayName === 'string' ? x.displayName : undefined,
          isBot: x.isBot === true ? true : undefined,
        }))
    : [];

  return {
    ok: true,
    claims: {
      sessionId: p.sessionId,
      game: p.game,
      mode: typeof p.mode === 'string' ? p.mode : 'live',
      matchType: typeof p.matchType === 'string' ? p.matchType : 'matchmaking',
      roomCode: typeof p.roomCode === 'string' && p.roomCode ? p.roomCode : undefined,
      playerId: p.playerId,
      role: p.role === 'spectator' ? 'spectator' : 'player',
      players,
      exp: typeof p.exp === 'number' ? p.exp : undefined,
    },
  };
}

/** What the client does once it is connected (and has found no match to resume). */
export type Entry =
  | { kind: 'spectate' }
  | { kind: 'queue' }
  | { kind: 'host'; roomCode: string }
  | { kind: 'join'; roomCode: string }
  | { kind: 'hosted' }
  | { kind: 'unsupported'; reason: string };

/**
 * - spectator token            -> watch a room (needs its room id, supplied separately)
 * - matchmaking / bot          -> join the matchmaking queue (a bot is paired by the server)
 * - private                    -> the host (first on the roster) creates the room; the joiner joins by code
 * - hosted                     -> the tenant's backend forms the match through the REST hosted endpoints;
 *                                 the client only has to be connected and wait for game:started
 */
export function entryFor(claims: TokenClaims): Entry {
  if (claims.role === 'spectator') return { kind: 'spectate' };
  switch (claims.matchType) {
    case 'matchmaking':
    case 'bot':
      return { kind: 'queue' };
    case 'private': {
      if (!claims.roomCode) return { kind: 'unsupported', reason: 'This private-room link has no room code.' };
      const isHost = claims.players[0]?.id === claims.playerId;
      return isHost ? { kind: 'host', roomCode: claims.roomCode } : { kind: 'join', roomCode: claims.roomCode };
    }
    case 'hosted':
      return { kind: 'hosted' };
    default:
      return { kind: 'unsupported', reason: `Unknown match type "${claims.matchType}".` };
  }
}

/** The name to show for this player: what the roster says, else a neutral fallback. */
export function displayNameFor(claims: TokenClaims): string {
  const me = claims.players.find((p) => p.id === claims.playerId);
  const name = me?.displayName?.trim();
  return name ? name.slice(0, 40) : 'Player';
}
