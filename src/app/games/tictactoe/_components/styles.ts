/**
 * Styles for the tic-tac-toe pages, as one string rendered in a <style> tag.
 *
 * Deliberately not a .css / .module.css file: this repo's postcss.config.mjs loads @tailwindcss/postcss, which is not
 * in package.json, so the first CSS file imported anywhere would fail the Next build until that is sorted out.
 * Every class starts with "ttt-" and nothing here targets bare elements except the page background.
 */
export const TTT_CSS = `
body { margin: 0; }
.ttt-root {
  --bg: #f6f5f1; --panel: #ffffff; --ink: #1d1d1f; --muted: #6b6b70; --line: #dcdad2;
  --x: #d1493f; --o: #1f6fb5; --accent: #1d1d1f; --on-accent: #ffffff; --win: #2e8b57;
  --warn-bg: #fff4d6; --warn-ink: #6b4a00; --err-bg: #fde7e4; --err-ink: #8a1f14; --ok-bg: #e3f4ea; --ok-ink: #1c5a37;
  --cell: #fbfaf7; --cell-hover: #efede5;
  min-height: 100vh; min-height: 100dvh; box-sizing: border-box; margin: 0; padding: 20px 16px 40px;
  display: flex; flex-direction: column; align-items: center; gap: 16px;
  background: var(--bg); color: var(--ink);
  font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  line-height: 1.4; color-scheme: light dark;
}
@media (prefers-color-scheme: dark) {
  .ttt-root {
    --bg: #141416; --panel: #1e1e22; --ink: #f1f1f3; --muted: #9a9aa2; --line: #34343a;
    --x: #ff7a6e; --o: #5ea8f0; --accent: #f1f1f3; --on-accent: #141416; --win: #5fcf94;
    --warn-bg: #3a2f10; --warn-ink: #f3d78a; --err-bg: #3d1c19; --err-ink: #ffb4ab; --ok-bg: #16301f; --ok-ink: #9fe3bb;
    --cell: #26262b; --cell-hover: #2f2f36;
  }
}
.ttt-root *, .ttt-root *::before, .ttt-root *::after { box-sizing: border-box; }
.ttt-root { overscroll-behavior: none; }
.ttt-shell { width: 100%; max-width: 420px; display: flex; flex-direction: column; gap: 14px; }
.ttt-title { margin: 0; font-size: 1.35rem; font-weight: 700; letter-spacing: -0.01em; }
.ttt-sub { margin: 0; color: var(--muted); font-size: 0.92rem; }
.ttt-card { background: var(--panel); border: 1px solid var(--line); border-radius: 16px; padding: 18px; display: flex; flex-direction: column; gap: 12px; }
.ttt-card h2 { margin: 0; font-size: 1.05rem; }
.ttt-card p { margin: 0; }
.ttt-center { text-align: center; align-items: center; }

.ttt-players { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.ttt-player { background: var(--panel); border: 2px solid var(--line); border-radius: 14px; padding: 10px 12px; display: flex; align-items: center; gap: 10px; min-width: 0; }
.ttt-player[data-active="true"] { border-color: var(--ink); }
.ttt-player[data-offline="true"] { opacity: 0.55; }
.ttt-player-mark { width: 26px; height: 26px; flex: none; }
.ttt-player-name { font-weight: 600; font-size: 0.95rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ttt-player-tag { color: var(--muted); font-size: 0.78rem; }

.ttt-status { margin: 0; text-align: center; font-weight: 600; min-height: 1.5em; }

.ttt-board { position: relative; width: 100%; max-width: 380px; margin: 0 auto; aspect-ratio: 1; display: grid; grid-template-columns: repeat(3, 1fr); grid-template-rows: repeat(3, 1fr); gap: 8px; touch-action: manipulation; }
.ttt-cell { position: relative; appearance: none; border: 0; border-radius: 14px; background: var(--cell); color: var(--ink); padding: 0; display: grid; place-items: center; cursor: default; -webkit-tap-highlight-color: transparent; font: inherit; }
.ttt-cell[data-playable="true"] { cursor: pointer; }
.ttt-cell[data-playable="true"]:hover { background: var(--cell-hover); }
.ttt-cell:focus-visible { outline: 3px solid var(--o); outline-offset: 2px; }
.ttt-cell[data-win="true"] { background: color-mix(in srgb, var(--win) 22%, var(--cell)); }
.ttt-glyph { width: 56%; height: 56%; display: block; }
.ttt-glyph[data-mark="X"] { color: var(--x); }
.ttt-glyph[data-mark="O"] { color: var(--o); }
.ttt-glyph[data-pending="true"] { opacity: 0.6; }
.ttt-ghost { position: absolute; inset: 0; display: grid; place-items: center; opacity: 0; transition: opacity 0.12s; pointer-events: none; }
.ttt-ghost .ttt-glyph { opacity: 0.28; }
.ttt-cell[data-playable="true"]:hover .ttt-ghost, .ttt-cell[data-playable="true"]:focus-visible .ttt-ghost { opacity: 1; }
@media (hover: none) { .ttt-ghost { display: none; } }
.ttt-strike { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.ttt-strike line { stroke: var(--win); stroke-width: 10; stroke-linecap: round; }

.ttt-btn { appearance: none; border: 1px solid var(--line); background: var(--panel); color: var(--ink); border-radius: 12px; padding: 11px 16px; font: inherit; font-weight: 600; cursor: pointer; min-height: 44px; }
.ttt-btn:hover { background: var(--cell-hover); }
.ttt-btn:focus-visible { outline: 3px solid var(--o); outline-offset: 2px; }
.ttt-btn[data-variant="primary"] { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
.ttt-btn[data-variant="primary"]:hover { opacity: 0.9; }
.ttt-btn[data-variant="danger"] { color: var(--err-ink); border-color: var(--err-ink); }
.ttt-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.ttt-row { display: flex; gap: 10px; flex-wrap: wrap; justify-content: center; }

.ttt-banner { border-radius: 12px; padding: 10px 14px; font-size: 0.9rem; display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.ttt-banner[data-tone="warn"] { background: var(--warn-bg); color: var(--warn-ink); }
.ttt-banner[data-tone="err"] { background: var(--err-bg); color: var(--err-ink); }
.ttt-banner[data-tone="ok"] { background: var(--ok-bg); color: var(--ok-ink); }
.ttt-banner button { appearance: none; background: transparent; border: 0; color: inherit; font: inherit; font-weight: 700; cursor: pointer; padding: 4px 8px; min-height: 32px; }

.ttt-code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 2rem; font-weight: 700; letter-spacing: 0.25em; padding: 8px 6px 8px 14px; background: var(--cell); border: 1px dashed var(--line); border-radius: 12px; }
.ttt-spinner { width: 28px; height: 28px; border-radius: 50%; border: 3px solid var(--line); border-top-color: var(--ink); animation: ttt-spin 0.9s linear infinite; }
@keyframes ttt-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .ttt-spinner { animation-duration: 3s; } .ttt-ghost { transition: none; } }

.ttt-result { text-align: center; }
.ttt-result h2 { font-size: 1.4rem; }
.ttt-result[data-verdict="win"] h2 { color: var(--win); }
.ttt-result[data-verdict="lose"] h2 { color: var(--err-ink); }

.ttt-field { width: 100%; font: inherit; padding: 11px 12px; border-radius: 12px; border: 1px solid var(--line); background: var(--cell); color: var(--ink); min-height: 44px; }
.ttt-field:focus-visible { outline: 3px solid var(--o); outline-offset: 1px; }
.ttt-seg { display: inline-flex; border: 1px solid var(--line); border-radius: 12px; overflow: hidden; }
.ttt-seg button { appearance: none; border: 0; background: var(--panel); color: var(--ink); font: inherit; padding: 9px 14px; cursor: pointer; min-height: 40px; }
.ttt-seg button[aria-pressed="true"] { background: var(--accent); color: var(--on-accent); font-weight: 600; }
.ttt-seg button:focus-visible { outline: 3px solid var(--o); outline-offset: -3px; }
.ttt-label { font-size: 0.82rem; color: var(--muted); font-weight: 600; }
.ttt-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
`;
