'use client';

import { useArcherySession } from '../_lib/useSession';
import type { TokenClaims } from '../_lib/token';
import { GameView } from './GameView';

/** The live game for one session token: connects, plays, reconnects. All drawing is in GameView. */
export function ArcheryGame({ token, claims, spectateRoomId }: { token: string; claims: TokenClaims; spectateRoomId: string | null }) {
  const { session, state } = useArcherySession(token, claims, spectateRoomId);
  return <GameView state={state} actions={session} />;
}
