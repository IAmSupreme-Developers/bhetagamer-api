'use client';

import { Page } from './GameView';
import { PlayOnline } from './PlayOnline';
import { Practice } from './Practice';
import { TokenForm } from './TokenForm';

export function Home() {
  return (
    <Page>
      <h1 className="ludo-title">Ludo</h1>
      <PlayOnline />
      <Practice />
      <TokenForm />
    </Page>
  );
}
