import type { Socket } from 'socket.io';
import { requireSession } from '@/lib/socket/session-auth';
import { resolvePoolConfig } from '@beta-gamer/pool';
import type { PoolConfig } from '@beta-gamer/pool';

/**
 * The AFK limits of one match, decided once when it starts. Pool owns this entirely (no shared file): the tenant's backend sends
 * `gameRules` with POST /v1/sessions (maxAutoShots, afk: { warnMs, timeoutMs }), the API passes it through untouched, and
 * @beta-gamer/pool validates and bounds it. The session's shared `afkConfig` is the fallback for the AFK numbers. When nothing is set
 * the numbers are the ones pool has always used (90 s to shoot, warning at 60 s, forfeit at the first timeout).
 *
 * "First connected player's session that carries a value wins", the same rule the other games use.
 */
export function resolveRoomPoolConfig(sockets: (Socket | null | undefined)[]): PoolConfig {
  let gameRules: unknown;
  let shared: { timeoutMs?: unknown; warnMs?: unknown } | undefined;
  for (const s of sockets) {
    if (!s) continue;
    const session = requireSession(s);
    if (gameRules === undefined && session?.gameRules) gameRules = session.gameRules;
    if (!shared && session?.afkConfig) shared = session.afkConfig;
  }
  return resolvePoolConfig(gameRules, shared);
}
