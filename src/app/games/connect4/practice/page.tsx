import type { Metadata } from 'next';
import { Practice } from '../_components/Practice';

export const metadata: Metadata = {
  title: 'Connect 4 · Practice',
  robots: { index: false, follow: false },
};

export default function Connect4PracticePage() {
  return <Practice />;
}
