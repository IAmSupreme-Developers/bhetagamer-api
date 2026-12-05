'use client';

import { useState } from 'react';
import { useConnect4Session } from '../_lib/useSession';
import type { TokenClaims } from '../_lib/token';
import { GameView } from './GameView';
import { mintMockSession } from './PlayOnline';

/** Sessions minted by /api/mockHostedServer/session have player ids that start with "mock_". Only those can start a new game from here. */
export const isMockPlayer = (playerId: string) => playerId.startsWith('mock_');

/** The live game for one session token: connects, plays, reconnects. All drawing is in GameView. */
export function Connect4Game({ token, claims, spectateRoomId }: { token: string; claims: TokenClaims; spectateRoomId: string | null }) {
  const { session, state } = useConnect4Session(token, claims, spectateRoomId);
  const [busy, setBusy] = useState(false);

  const playAgain = async () => {
    if (busy) return;
    setBusy(true);
    try { window.location.assign(await mintMockSession()); } catch { setBusy(false); }
  };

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
        playAgain: claims.role === 'player' && isMockPlayer(claims.playerId) ? playAgain : undefined,
      }}
    />
  );
}
