import type { Socket } from 'socket.io';
import { requireSession } from '@/lib/socket/session-auth';
import { resolveChessConfig } from '@beta-gamer/chess';
import type { ChessConfig } from '@beta-gamer/chess';

/**
 * The clock and AFK limits for one match, decided once when it starts. Chess owns this entirely (no shared file): the tenant's backend
 * sends `gameRules` with POST /v1/sessions (initialMs, incrementMs, maxAutoMoves, repetition, afk: { warnMs, timeoutMs }), the API passes
 * it through untouched, and @beta-gamer/chess validates and bounds it. The session's shared `afkConfig` is the fallback for the AFK
 * numbers, so a tenant that already sets it keeps working. When nothing is set the numbers are the ones chess has always used
 * (10 minutes, warning at 60 s, forfeit at 90 s).
 *
 * "First connected player's session that carries a value wins", the same rule ludo and archery use.
 */
export function resolveRoomChessConfig(sockets: (Socket | null | undefined)[]): ChessConfig {
  let gameRules: unknown;
  let shared: { timeoutMs?: unknown; warnMs?: unknown } | undefined;
  for (const s of sockets) {
    if (!s) continue;
    const session = requireSession(s);
    if (gameRules === undefined && session?.gameRules) gameRules = session.gameRules;
    if (!shared && session?.afkConfig) shared = session.afkConfig;
  }
  return resolveChessConfig(gameRules, shared);
}
