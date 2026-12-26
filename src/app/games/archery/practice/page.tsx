import type { Metadata } from 'next';
import { PracticeGame } from '../_components/PracticeGame';

export const metadata: Metadata = {
  title: 'Archery: practice',
  robots: { index: false, follow: false },
};

export default function ArcheryPracticePage() {
  return <PracticeGame />;
}
