/**
 * Styles for the Connect 4 pages, as one string rendered in a <style> tag.
 *
 * Deliberately not a .css / .module.css file: this repo's postcss.config.mjs loads @tailwindcss/postcss, which is not
 * in package.json, so the first CSS file imported anywhere would fail the Next build until that is sorted out.
 * Every class starts with "c4-" and nothing here targets bare elements except the page background.
 *
 * Design tokens live on .c4-root (light) and flip under prefers-color-scheme: dark. The board stays blue in both.
 */
export const C4_CSS = `
body { margin: 0; }
.c4-root {
  --bg-top: #ffffff; --bg-mid: #eaeef6; --bg-bot: #dfe5f1;
  --panel: #ffffff; --panel-2: #f5f7fb; --ink: #0f172a; --ink-2: #334155; --muted: #5b6577; --line: #dde3ee; --line-strong: #c3ccdc;
  --accent: #0f172a; --on-accent: #ffffff; --focus: #2f6bff;
  --red-1: #ff7b7b; --red-2: #e03447; --red-3: #a8182c;
  --yellow-1: #ffe27a; --yellow-2: #f7b500; --yellow-3: #c98a00;
  --board-1: #2f63f2; --board-2: #1b3fb8; --well: #0c1a4d; --board-shadow: rgba(18, 38, 120, 0.35);
  --ok: #148a53; --ok-bg: #e4f6ec; --ok-ink: #0f5e38;
  --warn-bg: #fff3d4; --warn-ink: #7a5200; --err-bg: #fde8e6; --err-ink: #8d1d12;
  --shadow: 0 1px 2px rgba(15, 23, 42, 0.05), 0 10px 30px rgba(15, 23, 42, 0.07);
  min-height: 100vh; min-height: 100dvh; box-sizing: border-box;
  display: flex; flex-direction: column; align-items: center;
  background: radial-gradient(1100px 520px at 50% -8%, var(--bg-top) 0%, var(--bg-mid) 58%, var(--bg-bot) 100%);
  background-color: var(--bg-bot);
  color: var(--ink);
  font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  font-feature-settings: "tnum" 1, "cv11" 1; line-height: 1.45; color-scheme: light dark;
  -webkit-font-smoothing: antialiased; overscroll-behavior: none;
}
@media (prefers-color-scheme: dark) {
  .c4-root {
    --bg-top: #16203d; --bg-mid: #0d1429; --bg-bot: #080d1c;
    --panel: #121a31; --panel-2: #172041; --ink: #eef2fb; --ink-2: #c7d0e4; --muted: #95a0b8; --line: #253150; --line-strong: #34436a;
    --accent: #eef2fb; --on-accent: #0d1429; --focus: #7aa2ff;
    --red-1: #ff8a8a; --red-2: #f0404f; --red-3: #b01e32;
    --yellow-1: #ffe786; --yellow-2: #fbc02d; --yellow-3: #d19000;
    --board-1: #2b58e0; --board-2: #1a38a5; --well: #060e33; --board-shadow: rgba(0, 0, 0, 0.55);
    --ok: #5fd49a; --ok-bg: #12301f; --ok-ink: #a4ecc6;
    --warn-bg: #3a2f10; --warn-ink: #f3d78a; --err-bg: #3e1d1a; --err-ink: #ffb9b0;
    --shadow: 0 1px 2px rgba(0, 0, 0, 0.4), 0 12px 32px rgba(0, 0, 0, 0.35);
  }
}
.c4-root *, .c4-root *::before, .c4-root *::after { box-sizing: border-box; }

/* ── Layout ── */
.c4-header { width: 100%; max-width: 600px; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 18px 20px 6px; }
.c4-brand { display: inline-flex; align-items: center; gap: 10px; color: inherit; text-decoration: none; font-weight: 700; letter-spacing: -0.01em; font-size: 1.02rem; }
.c4-brand svg { width: 30px; height: 30px; flex: none; }
.c4-shell { width: 100%; max-width: 600px; padding: 10px 20px 40px; display: flex; flex-direction: column; gap: 16px; flex: 1; }
.c4-card { background: var(--panel); border: 1px solid var(--line); border-radius: 20px; padding: 22px; display: flex; flex-direction: column; gap: 12px; box-shadow: var(--shadow); }
.c4-card h2 { margin: 0; font-size: 1.12rem; letter-spacing: -0.01em; }
.c4-card p { margin: 0; }
.c4-center { text-align: center; align-items: center; }
.c4-muted { color: var(--muted); font-size: 0.92rem; }
.c4-eyebrow { margin: 0; font-size: 0.72rem; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--muted); }
.c4-h1 { text-wrap: balance; margin: 0; font-size: clamp(2.1rem, 7vw, 2.9rem); line-height: 1.05; letter-spacing: -0.03em; font-weight: 800; }
.c4-sr { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }

/* ── Buttons, pills, inputs ── */
.c4-btn { appearance: none; display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 46px; padding: 0 20px; border-radius: 14px; border: 1px solid var(--line-strong); background: var(--panel); color: var(--ink); font: inherit; font-weight: 650; font-size: 0.97rem; cursor: pointer; text-decoration: none; transition: transform 0.08s ease, background 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease; -webkit-tap-highlight-color: transparent; }
.c4-btn:hover:not(:disabled) { background: var(--panel-2); border-color: var(--ink-2); }
.c4-btn:active:not(:disabled) { transform: translateY(1px); }
.c4-btn:disabled { opacity: 0.5; cursor: default; }
.c4-btn:focus-visible, .c4-seg button:focus-visible, .c4-link:focus-visible, .c4-field:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
.c4-btn[data-variant="primary"] { background: var(--accent); color: var(--on-accent); border-color: var(--accent); box-shadow: 0 6px 18px rgba(15, 23, 42, 0.22); }
.c4-btn[data-variant="primary"]:hover:not(:disabled) { background: var(--accent); filter: brightness(1.12); }
.c4-btn[data-variant="danger"] { background: var(--err-bg); color: var(--err-ink); border-color: transparent; }
.c4-btn[data-variant="ghost"] { background: transparent; border-color: transparent; color: var(--ink-2); }
.c4-btn[data-size="sm"] { min-height: 38px; padding: 0 14px; font-size: 0.88rem; border-radius: 11px; }
.c4-btn[data-block="true"] { width: 100%; }
.c4-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
@media (max-width: 420px) { .c4-actions { grid-template-columns: 1fr; } }
.c4-link { background: none; border: 0; padding: 4px 2px; color: var(--muted); font: inherit; font-size: 0.9rem; cursor: pointer; text-decoration: underline; text-underline-offset: 3px; }
.c4-link:hover { color: var(--ink); }
.c4-field { width: 100%; min-height: 46px; padding: 0 14px; border-radius: 12px; border: 1px solid var(--line-strong); background: var(--panel-2); color: var(--ink); font: inherit; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.88rem; }
.c4-label { font-size: 0.78rem; font-weight: 650; color: var(--muted); }

.c4-pill { display: inline-flex; align-items: center; gap: 8px; padding: 6px 12px; border-radius: 999px; border: 1px solid var(--line); background: var(--panel); font-size: 0.78rem; font-weight: 650; color: var(--ink-2); }
.c4-pill::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: var(--ok); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 22%, transparent); }
.c4-pill[data-state="reconnecting"]::before { background: #e8a200; box-shadow: 0 0 0 3px color-mix(in srgb, #e8a200 25%, transparent); animation: c4-blink 1.1s ease-in-out infinite; }
.c4-pill[data-state="idle"]::before { background: var(--muted); box-shadow: none; }
.c4-pill[data-state="practice"]::before { background: var(--focus); box-shadow: 0 0 0 3px color-mix(in srgb, var(--focus) 22%, transparent); }

.c4-seg { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 4px; padding: 4px; border-radius: 14px; background: var(--panel-2); border: 1px solid var(--line); }
.c4-seg button { appearance: none; border: 0; border-radius: 10px; min-height: 38px; background: transparent; color: var(--muted); font: inherit; font-size: 0.86rem; font-weight: 650; cursor: pointer; transition: background 0.15s, color 0.15s; }
.c4-seg button[aria-pressed="true"] { background: var(--panel); color: var(--ink); box-shadow: 0 1px 3px rgba(15, 23, 42, 0.14); }

.c4-banner { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 11px 14px; border-radius: 14px; font-size: 0.9rem; font-weight: 550; }
.c4-banner[data-tone="warn"] { background: var(--warn-bg); color: var(--warn-ink); }
.c4-banner[data-tone="err"] { background: var(--err-bg); color: var(--err-ink); }
.c4-banner button { appearance: none; border: 0; background: transparent; color: inherit; font: inherit; font-weight: 700; cursor: pointer; padding: 2px 6px; }

.c4-spinner { width: 30px; height: 30px; border-radius: 50%; border: 3px solid var(--line); border-top-color: var(--ink); animation: c4-spin 0.8s linear infinite; }
.c4-code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 2rem; font-weight: 800; letter-spacing: 0.3em; padding: 12px 8px 12px 20px; border-radius: 14px; background: var(--panel-2); border: 1px dashed var(--line-strong); }

/* ── Players and turn ── */
.c4-players { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.c4-player { position: relative; display: flex; align-items: center; gap: 12px; padding: 12px 14px; min-width: 0; border-radius: 18px; background: var(--panel); border: 1px solid var(--line); box-shadow: var(--shadow); transition: border-color 0.2s, box-shadow 0.2s, transform 0.2s; overflow: hidden; }
.c4-player[data-active="true"] { border-color: var(--ink); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ink) 12%, transparent), var(--shadow); }
.c4-player[data-offline="true"] { opacity: 0.55; }
.c4-avatar { width: 40px; height: 40px; flex: none; }
.c4-player-name { font-weight: 700; font-size: 0.98rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; letter-spacing: -0.01em; }
.c4-player-tag { font-size: 0.74rem; font-weight: 650; letter-spacing: 0.04em; color: var(--muted); text-transform: uppercase; }
.c4-player-tag[data-tone="turn"] { color: var(--ink); }
.c4-clock { position: absolute; left: 0; bottom: 0; height: 3px; background: #e8a200; width: 100%; transform-origin: left; }
.c4-turn { display: flex; align-items: center; justify-content: center; gap: 10px; min-height: 34px; font-weight: 700; font-size: 1.05rem; letter-spacing: -0.01em; text-align: center; }
.c4-turn-dot { width: 14px; height: 14px; border-radius: 50%; flex: none; }
.c4-turn-dot[data-disc="red"] { background: var(--red-2); box-shadow: 0 0 0 4px color-mix(in srgb, var(--red-2) 25%, transparent); }
.c4-turn-dot[data-disc="yellow"] { background: var(--yellow-2); box-shadow: 0 0 0 4px color-mix(in srgb, var(--yellow-2) 28%, transparent); }
.c4-turn[data-mine="true"] .c4-turn-dot { animation: c4-pulse 1.4s ease-in-out infinite; }

/* ── Board ── */
.c4-boardwrap { position: relative; width: 100%; max-width: 560px; margin: 0 auto; user-select: none; -webkit-user-select: none; touch-action: manipulation; }
.c4-board { display: block; width: 100%; height: auto; overflow: visible; }
.c4-frame { filter: drop-shadow(0 14px 22px var(--board-shadow)); }
.c4-cols { position: absolute; inset: 0; display: grid; }
.c4-col { appearance: none; border: 0; padding: 0; margin: 0; background: transparent; cursor: default; border-radius: 22px; position: relative; -webkit-tap-highlight-color: transparent; }
.c4-col[data-playable="true"] { cursor: pointer; }
.c4-col[data-playable="true"]:hover, .c4-col[data-playable="true"][data-kbd="true"]:focus-visible { background: linear-gradient(to bottom, rgba(255, 255, 255, 0), rgba(255, 255, 255, 0.14)); }
.c4-col:focus-visible { outline: 3px solid var(--focus); outline-offset: -3px; }
.c4-disc[data-pending="true"] { opacity: 0.72; }
/* Two animations drive transform here. The bounce must not apply before the fall ends (fill-mode forwards, not both),
   or its first keyframe would hold the disc at rest and cancel the fall. */
.c4-disc-drop { --fall-t: calc(0.3s + var(--fall) * 0.065s); animation: c4-fall var(--fall-t) cubic-bezier(0.45, 0, 0.9, 0.55) both, c4-settle 0.34s var(--fall-t) ease-out forwards; }
.c4-mark { opacity: 0; }
.c4-disc[data-last="true"] .c4-mark { opacity: 1; }
.c4-halo { opacity: 0; transform-box: fill-box; transform-origin: center; }
.c4-disc[data-win="true"] .c4-halo { opacity: 1; animation: c4-glow 1.3s ease-in-out infinite; }
.c4-disc { transition: filter 0.4s 0.2s; }
.c4-board[data-won="true"] .c4-disc:not([data-win="true"]) { filter: saturate(0.35) brightness(0.62); }
.c4-strike { stroke-dasharray: 1; stroke-dashoffset: 1; animation: c4-draw 0.55s 0.1s ease-out forwards; }
.c4-ghost { pointer-events: none; animation: c4-bob 1.1s ease-in-out infinite; }

/* ── Result ── */
.c4-result { align-items: center; text-align: center; gap: 8px; padding: 26px 22px; animation: c4-rise 0.38s ease-out both; }
.c4-result h2 { font-size: 1.7rem; letter-spacing: -0.02em; font-weight: 800; }
.c4-result[data-verdict="win"] { border-color: color-mix(in srgb, var(--ok) 55%, var(--line)); }
.c4-result[data-verdict="win"] h2 { color: var(--ok); }
.c4-result .c4-actions { width: 100%; margin-top: 8px; }
.c4-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.c4-toolbar-group { display: flex; align-items: center; gap: 8px; }
.c4-note { text-align: center; color: var(--muted); font-size: 0.88rem; }

/* ── Motion ── */
@keyframes c4-spin { to { transform: rotate(360deg); } }
@keyframes c4-blink { 50% { opacity: 0.35; } }
@keyframes c4-pulse { 50% { transform: scale(1.18); } }
@keyframes c4-rise { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
@keyframes c4-fall { from { transform: translateY(calc(var(--fall) * -100px)); } to { transform: translateY(0); } }
@keyframes c4-settle { 0% { transform: translateY(0); } 30% { transform: translateY(-9px); } 62% { transform: translateY(0); } 80% { transform: translateY(-3px); } 100% { transform: translateY(0); } }
@keyframes c4-glow { 50% { transform: scale(1.09); opacity: 0.55; } }
@keyframes c4-draw { to { stroke-dashoffset: 0; } }
@keyframes c4-bob { 50% { transform: translateY(5px); } }
@media (prefers-reduced-motion: reduce) {
  .c4-root *, .c4-root *::before, .c4-root *::after { animation-duration: 0.001s !important; animation-iteration-count: 1 !important; transition-duration: 0.001s !important; }
}
`;
