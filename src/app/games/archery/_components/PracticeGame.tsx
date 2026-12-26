'use client';

import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { PracticeSession } from '../_lib/practice';
import { GameView } from './GameView';

/** A match against a bot, all in the browser: no server, no token. */
export function PracticeGame() {
  const session = useMemo(() => new PracticeSession({}), []);
  useEffect(() => () => session.stop(), [session]);
  const state = useSyncExternalStore(session.subscribe, session.getState, session.getState);
  return (
    <>
      <GameView state={state} actions={session} title="Archery: practice" />
    </>
  );
}
