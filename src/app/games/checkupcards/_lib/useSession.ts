'use client';

import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { ChkobeSession } from './session';
import { createChkobeSocket } from './socket';
import type { TokenClaims } from './token';

/** One session per token (and spectated room). Starts on mount, disconnects on unmount. */
export function useChkobeSession(token: string, claims: TokenClaims, spectateRoomId: string | null) {
  const session = useMemo(
    () => new ChkobeSession({ claims, spectateRoomId, createSocket: () => createChkobeSocket(token) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [token, spectateRoomId],
  );

  useEffect(() => {
    session.start();
    return () => session.stop();
  }, [session]);

  const state = useSyncExternalStore(session.subscribe, session.getState, session.getState);
  return { session, state };
}
