import type { Metadata } from 'next';
import { Home } from './_components/Home';

export const metadata: Metadata = {
  title: 'Check-up Cards',
  robots: { index: false, follow: false },
};

export default function CheckupCardsIndexPage() {
  return <Home />;
}
