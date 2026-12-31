import type { Metadata } from 'next';
import { SettingsPage } from './_components/SettingsPage';

export const metadata: Metadata = {
  title: 'Runtime settings',
  robots: { index: false, follow: false },
};

export default function AdminSettingsPage() {
  return <SettingsPage />;
}
