/**
 * Styles for the Ludo pages, as one string rendered in a <style> tag.
 *
 * Deliberately not a .css / .module.css file: this repo's postcss.config.mjs loads @tailwindcss/postcss, which is not
 * in package.json, so the first CSS file imported anywhere would fail the Next build until that is sorted out.
 * Every class starts with "ludo-" and nothing here targets bare elements except the page background.
 */
export const LUDO_CSS = `
body { margin: 0; }
.ludo-root {
  --bg: #f6f5f1; --panel: #ffffff; --ink: #1d1d1f; --muted: #6b6b70; --line: #dcdad2;
  --accent: #1d1d1f; --on-accent: #ffffff; --board: #fbfaf7; --cell: #ffffff; --gold: #f2b705;
  --warn-bg: #fff4d6; --warn-ink: #6b4a00; --err-bg: #fde7e4; --err-ink: #8a1f14; --ok-bg: #e3f4ea; --ok-ink: #1c5a37;
  min-height: 100vh; min-height: 100dvh; box-sizing: border-box; margin: 0; padding: 20px 16px 40px;
  display: flex; flex-direction: column; align-items: center;
  background: var(--bg); color: var(--ink);
  font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  line-height: 1.4; color-scheme: light dark;
}
@media (prefers-color-scheme: dark) {
  .ludo-root {
    --bg: #141416; --panel: #1e1e22; --ink: #f1f1f3; --muted: #9a9aa2; --line: #34343a;
    --accent: #f1f1f3; --on-accent: #141416; --board: #26262b; --cell: #33333a; --gold: #ffd23f;
    --warn-bg: #3a2f10; --warn-ink: #f3d78a; --err-bg: #3d1c19; --err-ink: #ffb4ab; --ok-bg: #16301f; --ok-ink: #9fe3bb;
  }
}
.ludo-root *, .ludo-root *::before, .ludo-root *::after { box-sizing: border-box; }
.ludo-shell { width: 100%; max-width: 640px; display: flex; flex-direction: column; gap: 14px; }
.ludo-title { margin: 4px 0 0; font-size: 26px; font-weight: 700; letter-spacing: -0.01em; text-align: center; }
.ludo-card { background: var(--panel); border: 1px solid var(--line); border-radius: 14px; padding: 16px; }
.ludo-card h2 { margin: 0 0 6px; font-size: 17px; }
.ludo-center { text-align: center; }
.ludo-sub { margin: 0 0 12px; color: var(--muted); font-size: 14px; }
.ludo-label { font-size: 13px; color: var(--muted); }
.ludo-field { width: 100%; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--bg); color: var(--ink); font: inherit; }
.ludo-btn { appearance: none; border: 1px solid var(--line); background: var(--panel); color: var(--ink); border-radius: 10px; padding: 10px 16px; font: inherit; font-weight: 600; cursor: pointer; }
.ludo-btn[data-variant="primary"] { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
.ludo-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.ludo-btn:focus-visible, .ludo-token:focus-visible { outline: 3px solid var(--gold); outline-offset: 2px; }
.ludo-row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
.ludo-banner { padding: 10px 12px; border-radius: 10px; font-size: 14px; display: flex; justify-content: space-between; gap: 10px; align-items: center; }
.ludo-banner[data-tone="warn"] { background: var(--warn-bg); color: var(--warn-ink); }
.ludo-banner[data-tone="err"] { background: var(--err-bg); color: var(--err-ink); }
.ludo-banner[data-tone="ok"] { background: var(--ok-bg); color: var(--ok-ink); }
.ludo-banner button { appearance: none; border: 0; background: transparent; color: inherit; font: inherit; cursor: pointer; text-decoration: underline; }
.ludo-players { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; }
.ludo-player { display: flex; align-items: center; gap: 8px; padding: 6px 10px; border: 2px solid var(--line); border-radius: 999px; background: var(--panel); font-size: 14px; }
.ludo-player[data-turn="true"] { border-color: var(--gold); box-shadow: 0 0 0 2px color-mix(in srgb, var(--gold) 35%, transparent); }
.ludo-player[data-offline="true"] { opacity: 0.55; }
.ludo-dot { width: 14px; height: 14px; border-radius: 50%; display: inline-block; flex: none; }
.ludo-rank { font-size: 12px; font-weight: 700; color: var(--muted); }
.ludo-boardwrap { width: 100%; display: flex; justify-content: center; }
.ludo-board { width: min(100%, 560px); height: auto; border-radius: 12px; border: 1px solid var(--line); background: var(--board); touch-action: manipulation; }
.ludo-token { cursor: default; }
.ludo-token[data-movable="true"] { cursor: pointer; }
.ludo-ring { fill: none; stroke: var(--gold); stroke-width: 3; animation: ludo-pulse 1s ease-in-out infinite; transform-box: fill-box; transform-origin: center; }
@keyframes ludo-pulse { 0%, 100% { transform: scale(1); opacity: 1; } 50% { transform: scale(1.18); opacity: 0.6; } }
@media (prefers-reduced-motion: reduce) { .ludo-ring { animation: none; } }
.ludo-clock { width: 100%; height: 6px; border-radius: 999px; background: var(--line); overflow: hidden; }
.ludo-clock-fill { height: 100%; background: var(--ok-ink); transition: width 0.25s linear; }
.ludo-clock-fill[data-warning="true"] { background: var(--err-ink); }
@media (prefers-reduced-motion: reduce) { .ludo-clock-fill { transition: none; } }
.ludo-controls { display: flex; align-items: center; justify-content: center; gap: 16px; }
.ludo-die { width: 64px; height: 64px; flex: none; }
.ludo-status { text-align: center; font-weight: 600; font-size: 16px; min-height: 24px; }
.ludo-status[data-tone="mine"] { color: var(--ok-ink); }
.ludo-last { text-align: center; color: var(--muted); font-size: 14px; min-height: 20px; }
.ludo-panel { font-size: 13px; }
.ludo-panel summary { cursor: pointer; font-weight: 600; }
.ludo-panel dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 14px; margin: 10px 0 0; }
.ludo-panel dt { color: var(--muted); }
.ludo-panel dd { margin: 0; word-break: break-word; }
.ludo-bad { color: var(--err-ink); font-weight: 700; }
.ludo-good { color: var(--ok-ink); font-weight: 700; }
.ludo-spinner { width: 28px; height: 28px; border-radius: 50%; border: 3px solid var(--line); border-top-color: var(--accent); animation: ludo-spin 0.8s linear infinite; margin: 8px auto; }
@keyframes ludo-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .ludo-spinner { animation-duration: 2.4s; } }
.ludo-links { display: flex; flex-direction: column; gap: 6px; margin-top: 10px; }
.ludo-links a { color: var(--ink); }
`;
