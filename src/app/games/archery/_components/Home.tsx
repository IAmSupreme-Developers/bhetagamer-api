'use client';

import Link from 'next/link';
import { Page } from './GameView';
import { PlayOnline } from './PlayOnline';
import { TokenForm } from './TokenForm';

export function Home() {
  return (
    <Page>
      <h1 className="arc-title">Archery</h1>
      <PlayOnline />
      <section className="arc-card" aria-labelledby="arc-practice-h">
        <h2 id="arc-practice-h">Practice</h2>
        <p className="arc-sub">A match against a bot, right here in the browser. No server needed.</p>
        <Link href="/games/archery/practice" className="arc-btn" data-variant="primary" style={{ textAlign: 'center', textDecoration: 'none', display: 'grid', placeItems: 'center' }}>Practice vs bot</Link>
      </section>
      <TokenForm />
    </Page>
  );
}
