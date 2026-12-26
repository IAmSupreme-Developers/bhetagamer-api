import type { Metadata } from 'next';
import { Home } from './_components/Home';

export const metadata: Metadata = {
  title: 'Archery',
  robots: { index: false, follow: false },
};

export default function ArcheryIndexPage() {
  return <Home />;
}
