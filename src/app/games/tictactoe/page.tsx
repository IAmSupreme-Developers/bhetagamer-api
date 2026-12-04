import type { Metadata } from 'next';
import { Home } from './_components/Home';

export const metadata: Metadata = {
  title: 'Tic-Tac-Toe',
  robots: { index: false, follow: false },
};

export default function TictactoeIndexPage() {
  return <Home />;
}
