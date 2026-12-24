'use client';

import type { Card } from '@beta-gamer/chkobe';
import { PlayingCard } from './Cards';
import { Page } from './Shell';
import { PlayOnline } from './PlayOnline';
import { TokenForm } from './TokenForm';

/** A hand of cards, drawn only for the landing page. */
const SHOWCASE: Card[] = [
  { id: 'A_spades', rank: 'A', suit: 'spades', isJoker: false },
  { id: 'K_hearts', rank: 'K', suit: 'hearts', isJoker: false },
  { id: '7_diamonds', rank: '7', suit: 'diamonds', isJoker: false },
  { id: 'J_clubs', rank: 'J', suit: 'clubs', isJoker: false },
  { id: 'JOKER_red', rank: 'JOKER', suit: 'red', isJoker: true },
];
const TILT = [-14, -7, 0, 7, 14];

export function Home() {
  return (
    <Page>
      <section style={{ display: 'flex', flexDirection: 'column', gap: 18, paddingTop: 8 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <p className="cc-eyebrow">Beta Gamer</p>
          <h1 className="cc-h1">Empty your hand. Call Check.</h1>
          <p className="cc-muted" style={{ fontSize: '1.02rem' }}>
            Match the top card by suit or rank, make your opponents pick up, and be first to play your last card. Remember to call Check on your second-to-last.
          </p>
        </div>
        <div className="cc-fan" aria-hidden="true">
          {SHOWCASE.map((card, i) => (
            <div key={card.id} style={{ transform: `rotate(${TILT[i]}deg)` }}><PlayingCard card={card} decorative /></div>
          ))}
        </div>
        <div className="cc-actions" style={{ gridTemplateColumns: '1fr' }}>
          <PlayOnline />
        </div>
        <div style={{ textAlign: 'center' }}><TokenForm /></div>
      </section>
    </Page>
  );
}
