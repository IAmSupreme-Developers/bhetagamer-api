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
    router.push(`/games/tictactoe/${encodeURIComponent(token)}`);
  };

  return (
    <section className="ttt-card" aria-labelledby="ttt-token-h">
      <h2 id="ttt-token-h">Have a session link?</h2>
      <p className="ttt-sub">Paste the player token your backend got from <code>POST /v1/sessions</code>. It expires after five minutes.</p>
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 10 }} noValidate>
        <label className="ttt-label" htmlFor="ttt-token">Session token</label>
        <input
          id="ttt-token"
          className="ttt-field"
          type="text"
          value={value}
          onChange={(e) => { setValue(e.target.value); if (error) setError(null); }}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'ttt-token-err' : undefined}
          placeholder="eyJhbGciOi…"
        />
        {error ? <div id="ttt-token-err" className="ttt-banner" data-tone="err" role="alert">{error}</div> : null}
        <button type="submit" className="ttt-btn" data-variant="primary" disabled={value.trim() === ''}>Open game</button>
      </form>
    </section>
  );
}
