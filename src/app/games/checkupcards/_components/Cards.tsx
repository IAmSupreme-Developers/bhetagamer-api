'use client';

import type { Card } from '@beta-gamer/chkobe';
import { cardName, isRed, suitSymbol } from '../_lib/machine';

/**
 * A playing card, drawn in CSS and text (no images). `decorative` hides it from screen readers, for cards that sit
 * inside a button whose own label already says what the card is.
 */
export function PlayingCard({ card, size, decorative = false }: { card: Card; size?: 'sm'; decorative?: boolean }) {
  const a11y = decorative ? { 'aria-hidden': true as const } : { role: 'img' as const, 'aria-label': cardName(card) };
  return (
    <div className="cc-pcard" data-red={isRed(card) ? 'true' : 'false'} data-size={size} {...a11y}>
      {card.isJoker ? (
        <div className="cc-joker-face"><div>★<small>JOKER</small></div></div>
      ) : (
        <>
          <div className="cc-corner"><span>{card.rank}</span><span>{suitSymbol(card.suit)}</span></div>
          <div className="cc-pip">{suitSymbol(card.suit)}</div>
          <div className="cc-corner" data-flip="true"><span>{card.rank}</span><span>{suitSymbol(card.suit)}</span></div>
        </>
      )}
    </div>
  );
}

/** The back of a card: the deck, and other players' hands. */
export function CardBack({ size }: { size?: 'sm' }) {
  return <div className="cc-pcard" data-back="true" data-size={size} aria-hidden="true" />;
}

/** One card in my hand: a button when it can be played, otherwise a dimmed card that says why it cannot. */
export function HandCard({ card, playable, chosen, onChoose }: { card: Card; playable: boolean; chosen?: boolean; onChoose: (card: Card) => void }) {
  return (
    <button
      type="button"
      className="cc-hand-card"
      data-playable={playable ? 'true' : 'false'}
      data-chosen={chosen ? 'true' : undefined}
      aria-label={`${cardName(card)}${playable ? ', playable' : ', not playable now'}`}
      aria-disabled={playable ? undefined : true}
      onClick={() => { if (playable) onChoose(card); }}
    >
      <PlayingCard card={card} decorative />
    </button>
  );
}
