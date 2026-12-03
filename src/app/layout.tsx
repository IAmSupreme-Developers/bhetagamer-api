/**
 * 🎯 This app has no pages at all — only API routes. Next.js App
 * Router still requires a root layout to exist for the build to work,
 * even when nothing ever renders it. Kept deliberately minimal.
 */
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
