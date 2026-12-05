'use client';

import type { Cell } from '@beta-gamer/connect4';
import { Board } from './Board';
import { Page } from './Shell';
import { PlayOnline } from './PlayOnline';
import { TokenForm } from './TokenForm';

const R = 'red' as const;
const Y = 'yellow' as const;
const _ = null;

/** A position a few moves in, drawn only for the landing page (6 rows x 7 columns, row 0 at the top). */
const SHOWCASE: Cell[] = [
  _, _, _, _, _, _, _,
  _, _, _, _, _, _, _,
  _, _, _, R, _, _, _,
  _, _, _, Y, R, _, _,
  _, _, Y, R, Y, _, _,
  _, R, Y, Y, R, R, Y,
];

export function Home() {
  return (
    <Page>
      <section className="c4-hero" style={{ display: 'flex', flexDirection: 'column', gap: 18, paddingTop: 8 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <p className="c4-eyebrow">Beta Gamer</p>
          <h1 className="c4-h1">Connect four. Win the game.</h1>
          <p className="c4-muted" style={{ fontSize: '1.02rem' }}>Drop discs, block your opponent, line up four. Play a live match or sharpen up against the computer.</p>
        </div>
        <Board rows={6} cols={7} cells={SHOWCASE} playable={[]} winningCells={null} lastMove={38} drop={null} decorative />
        <div className="c4-actions">
          <PlayOnline />
          <a className="c4-btn" href="/games/connect4/practice">Practice</a>
        </div>
        <div style={{ textAlign: 'center' }}><TokenForm /></div>
      </section>
    </Page>
  );
}
