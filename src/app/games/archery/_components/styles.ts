/**
 * Styles for the archery pages, as one string rendered in a <style> tag (same reason as the other games: postcss.config.mjs loads
 * @tailwindcss/postcss, which is not in package.json, so a CSS import would break next build). Classes start with "arc-".
 */
export const ARC_CSS = `
body { margin: 0; }
.arc-root {
  --bg: #f6f5f1; --panel: #ffffff; --ink: #1d1d1f; --muted: #6b6b70; --line: #dcdad2;
  --gold: #d1493f; --blue: #1f6fb5; --accent: #1d1d1f; --on-accent: #ffffff; --win: #2e8b57;
  --warn-bg: #fff4d6; --warn-ink: #6b4a00; --err-bg: #fde7e4; --err-ink: #8a1f14; --ok-bg: #e3f4ea; --ok-ink: #1c5a37;
  --cell: #fbfaf7; --cell-hover: #efede5;
  min-height: 100vh; min-height: 100dvh; box-sizing: border-box; margin: 0; padding: 20px 16px 40px;
  display: flex; flex-direction: column; align-items: center; gap: 16px;
  background: var(--bg); color: var(--ink);
  font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  line-height: 1.4; color-scheme: light dark;
}
@media (prefers-color-scheme: dark) {
  .arc-root {
    --bg: #141416; --panel: #1e1e22; --ink: #f1f1f3; --muted: #9a9aa2; --line: #34343a;
    --gold: #ff7a6e; --blue: #5ea8f0; --accent: #f1f1f3; --on-accent: #141416; --win: #5fcf94;
    --warn-bg: #3a2f10; --warn-ink: #f3d78a; --err-bg: #3d1c19; --err-ink: #ffb4ab; --ok-bg: #16301f; --ok-ink: #9fe3bb;
    --cell: #26262b; --cell-hover: #2f2f36;
  }
}
.arc-root *, .arc-root *::before, .arc-root *::after { box-sizing: border-box; }
.arc-root { overscroll-behavior: none; }
.arc-shell { width: 100%; max-width: 560px; display: flex; flex-direction: column; gap: 14px; }
.arc-title { margin: 0; font-size: 1.35rem; font-weight: 700; letter-spacing: -0.01em; }
.arc-sub { margin: 0; color: var(--muted); font-size: 0.92rem; }
.arc-card { background: var(--panel); border: 1px solid var(--line); border-radius: 16px; padding: 18px; display: flex; flex-direction: column; gap: 12px; }
.arc-card h2 { margin: 0; font-size: 1.05rem; }
.arc-card p { margin: 0; }
.arc-center { text-align: center; align-items: center; }

.arc-players { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.arc-player { background: var(--panel); border: 2px solid var(--line); border-radius: 14px; padding: 10px 12px; display: flex; align-items: center; gap: 10px; min-width: 0; }
.arc-player[data-active="true"] { border-color: var(--ink); }
.arc-player[data-offline="true"] { opacity: 0.55; }
.arc-player-mark { width: 26px; height: 26px; flex: none; }
.arc-player-name { font-weight: 600; font-size: 0.95rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.arc-player-tag { color: var(--muted); font-size: 0.78rem; }

.arc-status { margin: 0; text-align: center; font-weight: 600; min-height: 1.5em; }


.arc-btn { appearance: none; border: 1px solid var(--line); background: var(--panel); color: var(--ink); border-radius: 12px; padding: 11px 16px; font: inherit; font-weight: 600; cursor: pointer; min-height: 44px; }
.arc-btn:hover { background: var(--cell-hover); }
.arc-btn:focus-visible { outline: 3px solid var(--blue); outline-offset: 2px; }
.arc-btn[data-variant="primary"] { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
.arc-btn[data-variant="primary"]:hover { opacity: 0.9; }
.arc-btn[data-variant="danger"] { color: var(--err-ink); border-color: var(--err-ink); }
.arc-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.arc-row { display: flex; gap: 10px; flex-wrap: wrap; justify-content: center; }

.arc-banner { border-radius: 12px; padding: 10px 14px; font-size: 0.9rem; display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.arc-banner[data-tone="warn"] { background: var(--warn-bg); color: var(--warn-ink); }
.arc-banner[data-tone="err"] { background: var(--err-bg); color: var(--err-ink); }
.arc-banner[data-tone="ok"] { background: var(--ok-bg); color: var(--ok-ink); }
.arc-banner button { appearance: none; background: transparent; border: 0; color: inherit; font: inherit; font-weight: 700; cursor: pointer; padding: 4px 8px; min-height: 32px; }

.arc-code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 2rem; font-weight: 700; letter-spacing: 0.25em; padding: 8px 6px 8px 14px; background: var(--cell); border: 1px dashed var(--line); border-radius: 12px; }
.arc-spinner { width: 28px; height: 28px; border-radius: 50%; border: 3px solid var(--line); border-top-color: var(--ink); animation: arc-spin 0.9s linear infinite; }
@keyframes arc-spin { to { transform: rotate(360deg); } }

.arc-result { text-align: center; }
.arc-result h2 { font-size: 1.4rem; }
.arc-result[data-verdict="win"] h2 { color: var(--win); }
.arc-result[data-verdict="lose"] h2 { color: var(--err-ink); }

.arc-field { width: 100%; font: inherit; padding: 11px 12px; border-radius: 12px; border: 1px solid var(--line); background: var(--cell); color: var(--ink); min-height: 44px; }
.arc-field:focus-visible { outline: 3px solid var(--blue); outline-offset: 1px; }
.arc-seg { display: inline-flex; border: 1px solid var(--line); border-radius: 12px; overflow: hidden; }
.arc-seg button { appearance: none; border: 0; background: var(--panel); color: var(--ink); font: inherit; padding: 9px 14px; cursor: pointer; min-height: 40px; }
.arc-seg button[aria-pressed="true"] { background: var(--accent); color: var(--on-accent); font-weight: 600; }
.arc-seg button:focus-visible { outline: 3px solid var(--blue); outline-offset: -3px; }
.arc-label { font-size: 0.82rem; color: var(--muted); font-weight: 600; }
.arc-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

.arc-score { display: grid; grid-template-columns: 1fr auto 1fr; gap: 10px; align-items: stretch; }
.arc-pl { background: var(--panel); border: 2px solid var(--line); border-radius: 14px; padding: 10px 12px; min-width: 0; }
.arc-pl[data-active="true"] { border-color: var(--ink); }
.arc-pl[data-offline="true"] { opacity: 0.55; }
.arc-pl b { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.arc-pl .arc-pts { font-size: 1.7rem; font-weight: 800; line-height: 1.1; }
.arc-mid { display: grid; place-items: center; text-align: center; color: var(--muted); font-size: 0.8rem; padding: 0 4px; }
.arc-ends { width: 100%; border-collapse: collapse; font-size: 0.82rem; }
.arc-ends th, .arc-ends td { text-align: center; padding: 3px 6px; border-bottom: 1px solid var(--line); }
.arc-ends th:first-child, .arc-ends td:first-child { text-align: left; }
.arc-svg { width: 100%; height: auto; display: block; border-radius: 12px; background: var(--cell); touch-action: none; user-select: none; }
.arc-svg[data-aim="true"] { cursor: crosshair; }
.arc-help { color: var(--muted); font-size: 0.8rem; margin: 0; }
.arc-rack { position: relative; height: 104px; border: 1px dashed var(--line); border-radius: 12px; background: var(--cell); }
.arc-item { position: absolute; transform: translate(-50%, -50%); appearance: none; border: 2px solid var(--line); background: var(--panel); color: var(--ink); border-radius: 999px; padding: 3px 10px; font: inherit; font-size: 0.8rem; font-weight: 600; cursor: pointer; white-space: nowrap; }
.arc-item[aria-pressed="true"] { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
.arc-item:disabled { opacity: 0.5; cursor: not-allowed; }
.arc-two { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.arc-bar { height: 12px; border-radius: 999px; background: var(--line); overflow: hidden; }
.arc-bar > i { display: block; height: 100%; background: var(--win); width: 0; }
.arc-bar[data-tired="true"] > i { background: var(--err-ink); }
.arc-draw { appearance: none; width: 100%; border: 0; border-radius: 14px; min-height: 64px; font: inherit; font-weight: 800; font-size: 1.05rem; background: var(--accent); color: var(--on-accent); cursor: pointer; touch-action: none; user-select: none; }
.arc-draw:disabled { opacity: 0.45; cursor: not-allowed; }
.arc-draw[data-down="true"] { background: var(--win); color: #fff; }
.arc-hint { display: flex; gap: 14px; flex-wrap: wrap; align-items: center; justify-content: space-between; font-size: 0.85rem; }
.arc-check { display: inline-flex; gap: 6px; align-items: center; cursor: pointer; }
.arc-wind { display: flex; gap: 12px; align-items: center; }
.arc-wind svg { flex: none; }
.arc-big { font-size: 1.15rem; font-weight: 700; margin: 0; text-align: center; }
.arc-timer { font-variant-numeric: tabular-nums; font-weight: 700; }
`;
