/**
 * lifecycle.ts
 *
 * Shared room lifecycle utilities extracted from per-game socket handlers.
 * Covers the two operations that were copy-pasted across every game:
 *   1. safeActivateSession  — activate a GaaS session when a game starts
 *   2. safeMarkSessionEnded — end a session, dispatch webhook, persist record
 *
 * Also re-exports markSessionEnded from session.ts under a safe wrapper
 * so call sites never need dynamic imports.
 */

import type { GameType } from '../../gaas/types';

/**
 * Activate a pending GaaS session.
 * Call this inside startGame/startRoom once the room is created and players joined.
 * Safe to call with undefined sessionId — does nothing in that case.
 */
export async function safeActivateSession(
  sessionId: string | undefined,
  game: GameType,
): Promise<void> {
  if (!sessionId) return;
  try {
    const { activateSession } = await import('../../gaas/service');
    await activateSession(sessionId, game);
  } catch (err) {
    console.error(`[${game}] activateSession failed:`, err);
  }
}

/**
 * End a GaaS session, fire the webhook, and persist the game record.
 * Wraps markSessionEnded from session.ts with a consistent call signature.
 * Safe to call with undefined sessionId — does nothing in that case.
 */
export function safeMarkSessionEnded(
  roomId: string,
  game: GameType,
  winner: string | undefined,
  reason: string,
  extra?: Record<string, unknown>,
  places?: ReadonlyArray<string>,
): void {
  // markSessionEnded already guards on sessionId internally
  import('./session').then(({ markSessionEnded }) => {
    markSessionEnded(roomId, game, winner, reason, extra, places);
  }).catch(err => console.error(`[${game}] markSessionEnded import failed:`, err));
}
