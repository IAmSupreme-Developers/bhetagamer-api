'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { decodeToken } from '../_lib/token';

const PROBLEMS = {
  malformed: 'That does not look like a session token. It is three parts separated by dots.',
  wrong_game: 'That token is for a different game.',
  missing_player: 'That token has no player in it.',
} as const;

/** Open a live game from a session token your own backend minted (POST /v1/sessions). Nothing is sent from here. */
export function TokenForm() {
  const router = useRouter();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = (e: React.SyntheticEvent) => {
    e.preventDefault();
    const token = value.trim();
    const decoded = decodeToken(token);
    if (!decoded.ok) { setError(PROBLEMS[decoded.problem]); return; }
    setError(null);
    router.push(`/games/ludo/${encodeURIComponent(token)}`);
  };

  return (
    <section className="ludo-card" aria-labelledby="ludo-token-h">
      <h2 id="ludo-token-h">Have a session link?</h2>
      <p className="ludo-sub">Paste the player token your backend got from <code>POST /v1/sessions</code>. It expires after five minutes.</p>
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 10 }} noValidate>
        <label className="ludo-label" htmlFor="ludo-token">Session token</label>
        <input
          id="ludo-token"
          className="ludo-field"
          type="text"
          value={value}
          onChange={(e) => { setValue(e.target.value); if (error) setError(null); }}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'ludo-token-err' : undefined}
          placeholder="eyJhbGciOi…"
        />
        {error ? <div id="ludo-token-err" className="ludo-banner" data-tone="err" role="alert">{error}</div> : null}
        <button type="submit" className="ludo-btn" data-variant="primary" disabled={value.trim() === ''}>Open game</button>
      </form>
    </section>
  );
}
