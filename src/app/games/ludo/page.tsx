import type { Metadata } from 'next';
import { Home } from './_components/Home';

export const metadata: Metadata = {
  title: 'Ludo',
  robots: { index: false, follow: false },
};

export default function LudoIndexPage() {
  return <Home />;
}
