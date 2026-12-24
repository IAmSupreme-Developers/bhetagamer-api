'use client';

import { useState } from 'react';
import { decodeToken } from '../_lib/token';

const PROBLEMS = {
  malformed: 'That does not look like a session token. It is three parts separated by dots.',
  wrong_game: 'That token is for a different game.',
  missing_player: 'That token has no player in it.',
} as const;

/** For integrators: open a live game from a player token their own backend minted (POST /v1/sessions). Nothing is sent from here. */
export function TokenForm() {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = (e: React.SyntheticEvent) => {
    e.preventDefault();
    const token = value.trim();
    const decoded = decodeToken(token);
    if (!decoded.ok) { setError(PROBLEMS[decoded.problem]); return; }
    setError(null);
    window.location.assign(`/games/checkupcards/${encodeURIComponent(token)}`);
  };

  if (!open) {
    return <button type="button" className="cc-link" onClick={() => setOpen(true)}>Open with a session token</button>;
  }
  return (
    <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 10 }} noValidate>
      <label className="cc-label" htmlFor="cc-token">Player token from <code>POST /v1/sessions</code> for the game <code>chkobe</code> (valid for five minutes)</label>
      <input
        id="cc-token"
        className="cc-field"
        type="text"
        value={value}
        onChange={(e) => { setValue(e.target.value); if (error) setError(null); }}
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? 'cc-token-err' : undefined}
        placeholder="eyJhbGciOi…"
      />
      {error ? <div id="cc-token-err" className="cc-banner" data-tone="err" role="alert">{error}</div> : null}
      <button type="submit" className="cc-btn" disabled={value.trim() === ''}>Open game</button>
    </form>
  );
}
