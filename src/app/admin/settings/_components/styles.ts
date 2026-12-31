import type { CSSProperties } from 'react';

// Plain inline styles: this app has no global stylesheet (each page brings its own). Colours follow the browser's light or dark
// setting through the custom properties on `page`. One scale of sizes and spacing is used everywhere so the page stays calm.
const vars = {
  '--bg': 'Canvas', '--fg': 'CanvasText',
  '--card': 'light-dark(#ffffff, #1b1b1d)', '--page': 'light-dark(#f4f4f6, #0f0f10)',
  '--line': 'color-mix(in srgb, CanvasText 12%, Canvas)', '--soft': 'color-mix(in srgb, CanvasText 5%, Canvas)',
  '--muted': 'color-mix(in srgb, CanvasText 58%, Canvas)', '--accent': 'light-dark(#1a56db, #6ea0ff)',
  '--accent-bg': 'light-dark(rgba(26,86,219,0.08), rgba(110,160,255,0.10))', '--bad': 'light-dark(#b3261e, #ff8a80)',
  '--warn-bg': 'light-dark(#fff4d6, #3a2f0c)', '--warn-fg': 'light-dark(#7a5a00, #ffd666)', '--ok-bg': 'light-dark(#e6f4ea, #17301f)',
  '--bad-bg': 'light-dark(#fde7e9, #3d1a1f)',
} as CSSProperties;

const field: CSSProperties = {
  font: 'inherit', fontSize: 15, padding: '8px 12px', borderRadius: 10, border: '1px solid var(--line)', background: 'var(--page)', color: 'var(--fg)',
  boxSizing: 'border-box', textAlign: 'right', outline: 'none',
};
const button: CSSProperties = { font: 'inherit', fontSize: 14, padding: '9px 16px', borderRadius: 10, border: '1px solid var(--line)', background: 'var(--card)', color: 'var(--fg)', cursor: 'pointer' };

export const s: Record<string, CSSProperties> = {
  page: { ...vars, colorScheme: 'light dark', background: 'var(--page)', color: 'var(--fg)', minHeight: '100vh', padding: '28px 16px 140px', fontFamily: 'system-ui, sans-serif', fontSize: 15, lineHeight: 1.5 },
  wrap: { maxWidth: 860, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 18 },
  header: { display: 'flex', justifyContent: 'space-between', gap: 20, flexWrap: 'wrap', alignItems: 'flex-start' },
  headTitle: { flex: '1 1 420px', minWidth: 0 },
  headTools: { display: 'flex', gap: 14, alignItems: 'flex-start', marginLeft: 'auto' },
  h1: { fontSize: 22, fontWeight: 600, margin: 0 },
  sub: { color: 'var(--muted)', fontSize: 14, margin: '4px 0 0', maxWidth: 520 },
  last: { color: 'var(--muted)', fontSize: 12, lineHeight: 1.6, textAlign: 'right', margin: 0 },
  card: { background: 'var(--card)', border: '1px solid var(--line)', borderRadius: 16, padding: '16px 20px 4px', overflow: 'hidden' },
  cardClosed: { background: 'var(--card)', border: '1px solid var(--line)', borderRadius: 16, padding: 0, overflow: 'hidden' },
  h2: { fontSize: 17, fontWeight: 600, margin: '0 0 6px' },
  row: { position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap', padding: '16px 0', borderTop: '1px solid var(--line)' },
  rowDirty: { background: 'var(--accent-bg)', margin: '0 -20px', padding: '16px 20px' },
  bar3: { position: 'absolute', left: 0, top: 10, bottom: 10, width: 3, borderRadius: 2, background: 'var(--accent)' },
  label: { fontSize: 15, fontWeight: 500 },
  effect: { color: 'var(--muted)', fontSize: 14, margin: '3px 0 0' },
  strong: { color: 'var(--fg)', fontWeight: 600 },
  field, fieldDirty: { borderColor: 'var(--accent)' }, fieldBad: { borderColor: 'var(--bad)' },
  unit: { color: 'var(--muted)', fontSize: 13, width: 22 },
  chip: { fontSize: 12, padding: '3px 9px', borderRadius: 8, background: 'var(--accent-bg)', color: 'var(--accent)', whiteSpace: 'nowrap' },
  tag: { fontSize: 11, padding: '2px 8px', borderRadius: 7, background: 'var(--warn-bg)', color: 'var(--warn-fg)', marginLeft: 8 },
  reset: { font: 'inherit', fontSize: 12, background: 'none', border: 0, color: 'var(--muted)', cursor: 'pointer', padding: 0 },
  link: { font: 'inherit', fontSize: 12, background: 'none', border: 0, color: 'var(--accent)', cursor: 'pointer', padding: 0 },
  err: { color: 'var(--bad)', fontSize: 12, margin: '2px 0 0', textAlign: 'right' },
  fold: { width: '100%', textAlign: 'left', background: 'none', border: 0, color: 'inherit', font: 'inherit', cursor: 'pointer', padding: '16px 20px', display: 'flex', justifyContent: 'space-between', gap: 16, alignItems: 'center' },
  foldHint: { color: 'var(--muted)', fontSize: 13, margin: '2px 0 0' },
  th: { fontSize: 12, fontWeight: 400, color: 'var(--muted)', padding: '8px 8px', textAlign: 'right' },
  td: { padding: '6px 8px', textAlign: 'right', borderTop: '1px solid var(--line)' },
  tdGame: { padding: '6px 16px 6px 0', textAlign: 'left', borderTop: '1px solid var(--line)' },
  button,
  primary: { ...button, background: 'var(--accent)', borderColor: 'var(--accent)', color: 'light-dark(#fff, #0b1020)', fontWeight: 600, padding: '9px 22px' },
  off: { opacity: 0.45, cursor: 'not-allowed' },
  notice: { padding: '12px 16px', borderRadius: 12, fontSize: 14, margin: 0 },
  warn: { background: 'var(--warn-bg)', color: 'var(--warn-fg)' }, bad: { background: 'var(--bad-bg)' }, ok: { background: 'var(--ok-bg)' },
  bar: { position: 'fixed', left: 0, right: 0, bottom: 16, display: 'flex', justifyContent: 'center', padding: '0 16px', pointerEvents: 'none' },
  barIn: { pointerEvents: 'auto', width: '100%', maxWidth: 780, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '12px 16px', background: 'var(--card)', border: '1px solid var(--line)', borderRadius: 16, boxShadow: '0 12px 40px rgba(0,0,0,0.35)' },
  login: { maxWidth: 420, margin: '12vh auto 0', background: 'var(--card)', border: '1px solid var(--line)', borderRadius: 16, padding: 24 },
  logRow: { margin: 0, fontSize: 14, borderTop: '1px solid var(--line)', padding: '10px 0' },
  muted: { color: 'var(--muted)', fontSize: 13, margin: 0 },
};
