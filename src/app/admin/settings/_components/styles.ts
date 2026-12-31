import type { CSSProperties } from 'react';

// Plain inline styles: this app has no global stylesheet (each page brings its own), and colours follow the browser's
// light or dark setting through the custom properties on `page`.
const c = {
  '--bg': 'Canvas', '--fg': 'CanvasText', '--card': 'color-mix(in srgb, CanvasText 4%, Canvas)',
  '--line': 'color-mix(in srgb, CanvasText 18%, Canvas)', '--muted': 'color-mix(in srgb, CanvasText 62%, Canvas)',
  '--bad': 'light-dark(#b3261e, #ff8a80)', '--ok-bg': 'light-dark(#e6f4ea, #1e3a2a)', '--warn-bg': 'light-dark(#fff4d6, #4a3b10)',
  '--warn-text': 'light-dark(#7a5a00, #ffd666)', '--bad-bg': 'light-dark(#fde7e9, #4a1d22)', '--accent': 'light-dark(#1a56db, #8ab4ff)',
} as CSSProperties;

const button: CSSProperties = {
  font: 'inherit', fontSize: 14, padding: '8px 14px', borderRadius: 8, border: '1px solid var(--line)', background: 'var(--bg)', color: 'var(--fg)', cursor: 'pointer',
};

export const s: Record<string, CSSProperties> = {
  page: { ...c, colorScheme: 'light dark', background: 'var(--bg)', color: 'var(--fg)', minHeight: '100vh', padding: '24px 16px 120px', fontFamily: 'system-ui, sans-serif', fontSize: 15, lineHeight: 1.5, maxWidth: 920, margin: '0 auto' },
  header: { display: 'flex', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap', alignItems: 'flex-start', marginBottom: 16 },
  h1: { fontSize: 22, fontWeight: 600, margin: '0 0 4px' },
  h2: { fontSize: 17, fontWeight: 600, margin: '0 0 8px' },
  muted: { color: 'var(--muted)', fontSize: 14, margin: 0 },
  small: { color: 'var(--muted)', fontSize: 13, margin: '2px 0 0' },
  card: { border: '1px solid var(--line)', background: 'var(--card)', borderRadius: 12, padding: '16px 18px', marginBottom: 14 },
  row: { display: 'flex', gap: 16, flexWrap: 'wrap', padding: '12px 10px', borderTop: '1px solid var(--line)', borderLeft: '3px solid transparent' },
  rowDirty: { borderLeft: '3px solid var(--accent)', background: 'color-mix(in srgb, var(--accent) 8%, transparent)' },
  fieldLabel: { fontWeight: 500, fontSize: 15 },
  label: { display: 'block', fontSize: 13, color: 'var(--muted)', marginBottom: 4 },
  input: { font: 'inherit', fontSize: 15, padding: '7px 10px', borderRadius: 8, border: '1px solid var(--line)', background: 'var(--bg)', color: 'var(--fg)', boxSizing: 'border-box' },
  inline: { display: 'inline-flex', gap: 8, alignItems: 'center' },
  tag: { fontSize: 11, padding: '1px 7px', borderRadius: 6, background: 'color-mix(in srgb, CanvasText 10%, Canvas)', marginLeft: 6, whiteSpace: 'nowrap' },
  tagRisk: { background: 'var(--warn-bg)', color: 'var(--warn-text)' },
  button,
  primary: { ...button, background: 'var(--accent)', borderColor: 'var(--accent)', color: 'light-dark(#fff, #0b1020)', fontWeight: 600 },
  link: { font: 'inherit', fontSize: 13, background: 'none', border: 'none', color: 'var(--accent)', padding: 0, cursor: 'pointer', textDecoration: 'underline' },
  error: { color: 'var(--bad)', fontSize: 14, margin: '6px 0' },
  notice: { padding: '10px 14px', borderRadius: 8, margin: '0 0 14px', fontSize: 14 },
  ok: { background: 'var(--ok-bg)' },
  warn: { background: 'var(--warn-bg)' },
  errorBox: { background: 'var(--bad-bg)' },
  bar: { position: 'sticky', bottom: 0, display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap', padding: '12px 14px', margin: '0 0 14px', border: '1px solid var(--line)', borderRadius: 12, background: 'var(--bg)', boxShadow: '0 -4px 14px rgba(0,0,0,0.08)' },
  off: { opacity: 0.45, cursor: 'not-allowed' },
  logRow: { margin: '0 0 8px', fontSize: 14, borderTop: '1px solid var(--line)', paddingTop: 8 },
};
