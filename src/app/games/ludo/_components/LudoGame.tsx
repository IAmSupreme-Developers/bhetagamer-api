'use client';

import { useEffect, useState } from 'react';
import { useLudoSession } from '../_lib/useSession';
import type { TokenClaims } from '../_lib/token';
import { GameView, Page } from './GameView';

/** A clock that ticks while `active` (used for the AFK countdown). Starts at 0 so server and client first render agree. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

export function LudoGame({ token, claims, spectateRoomId }: { token: string; claims: TokenClaims; spectateRoomId: string | null }) {
  const { session, state } = useLudoSession(token, claims, spectateRoomId);
  const now = useNow(state.clock !== null || state.afk !== null);
  return (
    <Page>
      <h1 className="ludo-title">Ludo</h1>
      <GameView state={state} actions={session} now={now} />
    </Page>
  );
}
