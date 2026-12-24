'use client';

import { useState } from 'react';

/**
 * One-click live game for local testing: asks the mock hosted server (/api/mockHostedServer/session) for a
 * matchmaking session token, then opens the game page with it. Returns the redirect URL so callers can navigate.
 * The game is "chkobe" on the server (that is the token's game and the socket namespace); this page is called
 * checkupcards, which the mock route knows how to map.
 */
export async function mintMockSession(): Promise<string> {
  const res = await fetch('/api/mockHostedServer/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ game: 'chkobe', matchType: 'matchmaking' }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || typeof data?.redirectUrl !== 'string') {
    throw new Error(data?.error ?? `Could not create a session (${res.status}).`);
  }
  return data.redirectUrl;
}

export function PlayOnline() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      window.location.assign(await mintMockSession());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create a session.');
      setBusy(false);
    }
  };

  return (
    <>
      {error ? <div className="cc-banner" data-tone="err" role="alert">{error}</div> : null}
      <button type="button" className="cc-btn" data-variant="primary" onClick={start} disabled={busy}>
        {busy ? 'Finding a match…' : 'Play online'}
      </button>
    </>
  );
}
