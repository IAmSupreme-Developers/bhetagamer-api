import type { Metadata } from 'next';
import { Home } from './_components/Home';

export const metadata: Metadata = {
  title: 'Connect 4',
  robots: { index: false, follow: false },
};

export default function Connect4IndexPage() {
  return <Home />;
}
