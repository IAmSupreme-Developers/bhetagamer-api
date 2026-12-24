'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

interface Minted { redirectUrl: string; playerId: string }

async function mint(): Promise<Minted> {
  const res = await fetch('/api/mockHostedServer/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // Ask for comfortable turn limits, per action: the server default is 15 s each, which is very tight when you drive two
    // windows by hand. This travels as the session's `gameRules.afk` (Ludo's own setting, see src/lib/games/ludo/afk.ts).
    // The dev mock route only forwards it after the small patch in this folder's README; until then the default applies.
    body: JSON.stringify({ game: 'ludo', matchType: 'matchmaking', gameRules: { afk: { rollTimeoutMs: 30_000, moveTimeoutMs: 45_000 } } }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || typeof data?.redirectUrl !== 'string') throw new Error(data?.error ?? `Could not create a session (${res.status}).`);
  return { redirectUrl: data.redirectUrl, playerId: String(data.playerId ?? '') };
}

/**
 * Live games for local testing. A Ludo match needs at least two players, so "Two-player test" mints two guest
 * sessions and gives you one link each: open both (two tabs, or two windows) and the game starts about
 * ten seconds after the second one joins the queue.
 */
export function PlayOnline() {
  const router = useRouter();
  const [busy, setBusy] = useState<'one' | 'two' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pair, setPair] = useState<Minted[] | null>(null);

  const findMatch = async () => {
    setBusy('one'); setError(null);
    try { router.push((await mint()).redirectUrl); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not create a session.'); setBusy(null); }
  };

  const twoPlayers = async () => {
    setBusy('two'); setError(null); setPair(null);
    try { setPair([await mint(), await mint()]); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not create the sessions.'); }
    setBusy(null);
  };

  return (
    <section className="ludo-card" aria-labelledby="ludo-online-h">
      <h2 id="ludo-online-h">Play online</h2>
      <p className="ludo-sub">Uses the mock hosted server to get session tokens. Live games run on the real Ludo server handlers. Heads up: the server removes a player who does not act in time (15 seconds per action by default), and the other player wins.</p>
      <div className="ludo-row">
        <button type="button" className="ludo-btn" data-variant="primary" onClick={findMatch} disabled={busy !== null}>
          {busy === 'one' ? 'Finding a match…' : 'Find a match'}
        </button>
        <button type="button" className="ludo-btn" onClick={twoPlayers} disabled={busy !== null}>
          {busy === 'two' ? 'Creating…' : 'Two-player test'}
        </button>
      </div>
      {error ? <div className="ludo-banner" data-tone="err" role="alert" style={{ marginTop: 10 }}>{error}</div> : null}
      {pair ? (
        <div className="ludo-links">
          <span className="ludo-label">Open both links (each in its own tab). The game starts about 10 seconds after the second player joins.</span>
          {pair.map((p, i) => (
            <a key={p.playerId} href={p.redirectUrl} target="_blank" rel="noopener noreferrer">Open player {i + 1} ↗</a>
          ))}
        </div>
      ) : null}
    </section>
  );
}
