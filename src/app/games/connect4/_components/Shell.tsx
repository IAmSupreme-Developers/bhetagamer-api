'use client';

import { useId } from 'react';
import type { ReactNode } from 'react';
import type { Disc } from '@beta-gamer/connect4';
import { C4_CSS } from './styles';

/** The page frame: header with the wordmark, and a centred column for everything else. */
export function Page({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <main className="c4-root">
      <style>{C4_CSS}</style>
      <header className="c4-header">
        <a className="c4-brand" href="/games/connect4" aria-label="Connect 4 home">
          <Logo />
          <span>Connect 4</span>
        </a>
        {right ?? null}
      </header>
      <div className="c4-shell">{children}</div>
    </main>
  );
}

function Logo() {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="9" fill="var(--board-1)" />
      <circle cx="11" cy="12" r="5.2" fill="var(--red-2)" />
      <circle cx="21" cy="12" r="5.2" fill="var(--yellow-2)" />
      <circle cx="11" cy="22" r="5.2" fill="var(--yellow-2)" />
      <circle cx="21" cy="22" r="5.2" fill="var(--red-2)" />
    </svg>
  );
}

/** A single disc, for avatars and labels. */
export function DiscIcon({ disc, className = 'c4-avatar' }: { disc: Disc; className?: string }) {
  const id = useId().replace(/:/g, '');
  return (
    <svg className={className} viewBox="-50 -50 100 100" aria-hidden="true" focusable="false">
      <defs>
        <radialGradient id={id} cx="36%" cy="32%" r="78%">
          <stop offset="0%" stopColor={`var(--${disc}-1)`} />
          <stop offset="55%" stopColor={`var(--${disc}-2)`} />
          <stop offset="100%" stopColor={`var(--${disc}-3)`} />
        </radialGradient>
      </defs>
      <circle r="44" fill={`url(#${id})`} />
      <circle r="29" fill="none" stroke={disc === 'red' ? 'rgba(90,0,15,0.28)' : 'rgba(120,70,0,0.26)'} strokeWidth="4" />
    </svg>
  );
}

export function Spinner() {
  return <div className="c4-spinner" role="status" aria-label="Loading" />;
}

export type PillState = 'online' | 'reconnecting' | 'idle' | 'practice';
const PILL_TEXT: Record<PillState, string> = { online: 'Live', reconnecting: 'Reconnecting', idle: 'Connecting', practice: 'Practice' };

export function Pill({ state }: { state: PillState }) {
  return <span className="c4-pill" data-state={state} role="status">{PILL_TEXT[state]}</span>;
}

export interface PlayerCardProps {
  name: string;
  disc: Disc;
  /** Small caption under the name: "You", "To move", "Offline", "Move in 12s"… */
  tag: string;
  active: boolean;
  offline?: boolean;
  /** Highlight the caption (it is whoever's turn it is). */
  emphasis?: boolean;
}

export function PlayersRow({ players }: { players: [PlayerCardProps, PlayerCardProps] }) {
  return (
    <div className="c4-players">
      {players.map((p) => (
        <div key={p.disc} className="c4-player" data-active={p.active ? 'true' : 'false'} data-offline={p.offline ? 'true' : undefined} data-disc={p.disc}>
          <DiscIcon disc={p.disc} />
          <div style={{ minWidth: 0 }}>
            <div className="c4-player-name">{p.name}</div>
            <div className="c4-player-tag" data-tone={p.emphasis ? 'turn' : undefined}>{p.tag || '\u00a0'}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

/** "Your turn" / "Ada's turn": a coloured dot for the side to move, and one sentence. */
export function TurnLine({ disc, text, mine }: { disc: Disc | null; text: string; mine: boolean }) {
  return (
    <p className="c4-turn" data-mine={mine ? 'true' : 'false'} role="status" aria-live="polite">
      {disc ? <span className="c4-turn-dot" data-disc={disc} aria-hidden="true" /> : null}
      <span>{text}</span>
    </p>
  );
}
