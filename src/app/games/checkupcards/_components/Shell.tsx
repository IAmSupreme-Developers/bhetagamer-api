'use client';

import type { ReactNode } from 'react';
import { CC_CSS } from './styles';

/** The page frame: header with the wordmark, and a centred column for everything else. */
export function Page({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <main className="cc-root">
      <style>{CC_CSS}</style>
      <header className="cc-header">
        <a className="cc-brand" href="/games/checkupcards" aria-label="Check-up Cards home">
          <Logo />
          <span>Check-up Cards</span>
        </a>
        {right ?? null}
      </header>
      <div className="cc-shell">{children}</div>
    </main>
  );
}

function Logo() {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="9" fill="var(--felt-2)" />
      <rect x="8" y="7" width="11" height="16" rx="2.4" fill="#fff" transform="rotate(-10 13 15)" />
      <rect x="13" y="9" width="11" height="16" rx="2.4" fill="#fff" stroke="var(--felt-edge)" strokeWidth="0.6" transform="rotate(8 18 17)" />
      <text x="18.6" y="20.6" fontSize="9" fontWeight="800" fill="#c8283c" textAnchor="middle" transform="rotate(8 18 17)">♥</text>
    </svg>
  );
}

export function Spinner() {
  return <div className="cc-spinner" role="status" aria-label="Loading" />;
}

export type PillState = 'online' | 'reconnecting' | 'idle';
const PILL_TEXT: Record<PillState, string> = { online: 'Live', reconnecting: 'Reconnecting', idle: 'Connecting' };

export function Pill({ state }: { state: PillState }) {
  return <span className="cc-pill" data-state={state} role="status">{PILL_TEXT[state]}</span>;
}
