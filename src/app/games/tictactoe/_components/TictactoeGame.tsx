'use client';

import { useTictactoeSession } from '../_lib/useSession';
import type { TokenClaims } from '../_lib/token';
import { GameView } from './GameView';

/** The live game for one session token: connects, plays, reconnects. All drawing is in GameView. */
export function TictactoeGame({ token, claims, spectateRoomId }: { token: string; claims: TokenClaims; spectateRoomId: string | null }) {
  const { session, state } = useTictactoeSession(token, claims, spectateRoomId);
  return (
    <GameView
      state={state}
      actions={{
        play: session.play,
        resign: session.resign,
        leaveQueue: session.leaveQueue,
        findMatch: session.findMatch,
        retryJoin: session.retryJoin,
        dismissNotice: session.dismissNotice,
      }}
    />
  );
}
