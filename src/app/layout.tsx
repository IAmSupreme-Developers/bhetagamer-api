/**
 * Root layout, required by the App Router. The app is mostly API routes; the only pages are the game clients under
 * /games/<game> (each brings its own styles, so nothing global is set here).
 */
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
