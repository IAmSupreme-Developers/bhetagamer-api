'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

/**
 * One-click live game for local testing: asks the mock hosted server (/api/mockHostedServer/session) for a
 * matchmaking session token, then opens the game page with it. Replaces pasting a token by hand.
 */
export function PlayOnline() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/mockHostedServer/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ game: 'tictactoe', matchType: 'matchmaking' }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || typeof data?.redirectUrl !== 'string') {
        throw new Error(data?.error ?? `Could not create a session (${res.status}).`);
      }
      router.push(data.redirectUrl);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create a session.');
      setBusy(false);
    }
  };

  return (
    <section className="ttt-card" aria-labelledby="ttt-online-h">
      <h2 id="ttt-online-h">Play online</h2>
      <p className="ttt-sub">Get a session from the mock hosted server and jump straight into matchmaking.</p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {error ? <div className="ttt-banner" data-tone="err" role="alert">{error}</div> : null}
        <button type="button" className="ttt-btn" data-variant="primary" onClick={start} disabled={busy}>
          {busy ? 'Finding a match…' : 'Find a match'}
        </button>
      </div>
    </section>
  );
}
