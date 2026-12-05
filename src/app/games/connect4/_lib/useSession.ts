'use client';

import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { Connect4Session } from './session';
import { createConnect4Socket } from './socket';
import type { TokenClaims } from './token';

/** One session per token (and spectated room). Starts on mount, disconnects on unmount. */
export function useConnect4Session(token: string, claims: TokenClaims, spectateRoomId: string | null) {
  const session = useMemo(
    () => new Connect4Session({ claims, spectateRoomId, createSocket: () => createConnect4Socket(token) }),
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
