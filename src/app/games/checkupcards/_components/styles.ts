/**
 * Styles for the Check-up Cards (Chkobe) pages, as one string rendered in a <style> tag.
 *
 * Deliberately not a .css / .module.css file: this repo's postcss.config.mjs loads @tailwindcss/postcss, which is not
 * in package.json, so the first CSS file imported anywhere would fail the Next build until that is sorted out
 * (the other game clients do the same). Every class starts with "cc-" and nothing here targets bare elements except
 * the page background.
 *
 * Design tokens live on .cc-root (light) and flip under prefers-color-scheme: dark. The table stays green in both.
 */
export const CC_CSS = `
body { margin: 0; }
.cc-root {
  --bg-top: #ffffff; --bg-mid: #eef1ef; --bg-bot: #e1e7e3;
  --panel: #ffffff; --panel-2: #f4f7f5; --ink: #101a16; --ink-2: #33433b; --muted: #5a6a61; --line: #dbe3de; --line-strong: #c0ccc5;
  --accent: #101a16; --on-accent: #ffffff; --focus: #2f6bff;
  --felt-1: #1c7a4e; --felt-2: #0f5535; --felt-edge: #0a3d26; --felt-ink: #e9f7ef;
  --card: #ffffff; --card-ink: #16202e; --card-red: #c8283c; --card-line: #cfd6d2;
  --back-1: #2a4fb8; --back-2: #1a3484; --back-pattern: rgba(255, 255, 255, 0.14);
  --gold: #f2b82e; --ok: #148a53; --ok-bg: #e4f6ec; --ok-ink: #0f5e38;
  --warn-bg: #fff3d4; --warn-ink: #7a5200; --err-bg: #fde8e6; --err-ink: #8d1d12;
  --shadow: 0 1px 2px rgba(15, 23, 42, 0.05), 0 10px 30px rgba(15, 23, 42, 0.07);
  --card-w: 64px; --card-h: 92px;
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
  .cc-root {
    --bg-top: #14201b; --bg-mid: #0b130f; --bg-bot: #070d0a;
    --panel: #111c17; --panel-2: #172620; --ink: #ecf4ef; --ink-2: #c4d3ca; --muted: #8fa398; --line: #223229; --line-strong: #324639;
    --accent: #ecf4ef; --on-accent: #0b130f; --focus: #7aa2ff;
    --felt-1: #176a43; --felt-2: #0c4a2e; --felt-edge: #062c1b;
    --card: #f7f8f6; --card-line: #3a4a41;
    --back-1: #3057c9; --back-2: #1d3a94;
    --ok: #5fd49a; --ok-bg: #12301f; --ok-ink: #a4ecc6;
    --warn-bg: #3a2f10; --warn-ink: #f3d78a; --err-bg: #3e1d1a; --err-ink: #ffb9b0;
    --shadow: 0 1px 2px rgba(0, 0, 0, 0.4), 0 12px 32px rgba(0, 0, 0, 0.35);
  }
}
@media (max-width: 440px) { .cc-root { --card-w: 54px; --card-h: 78px; } }
.cc-root *, .cc-root *::before, .cc-root *::after { box-sizing: border-box; }

/* ── Layout ── */
.cc-header { width: 100%; max-width: 680px; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 18px 20px 6px; }
.cc-brand { display: inline-flex; align-items: center; gap: 10px; color: inherit; text-decoration: none; font-weight: 700; letter-spacing: -0.01em; font-size: 1.02rem; }
.cc-brand svg { width: 30px; height: 30px; flex: none; }
.cc-shell { width: 100%; max-width: 680px; padding: 10px 20px 40px; display: flex; flex-direction: column; gap: 16px; flex: 1; }
.cc-card-panel { background: var(--panel); border: 1px solid var(--line); border-radius: 20px; padding: 22px; display: flex; flex-direction: column; gap: 12px; box-shadow: var(--shadow); }
.cc-card-panel h2 { margin: 0; font-size: 1.12rem; letter-spacing: -0.01em; }
.cc-card-panel p { margin: 0; }
.cc-center { text-align: center; align-items: center; }
.cc-muted { color: var(--muted); font-size: 0.92rem; }
.cc-eyebrow { margin: 0; font-size: 0.72rem; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--muted); }
.cc-h1 { text-wrap: balance; margin: 0; font-size: clamp(2.1rem, 7vw, 2.9rem); line-height: 1.05; letter-spacing: -0.03em; font-weight: 800; }
.cc-sr { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }

/* ── Buttons, pills, inputs ── */
.cc-btn { appearance: none; display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 46px; padding: 0 20px; border-radius: 14px; border: 1px solid var(--line-strong); background: var(--panel); color: var(--ink); font: inherit; font-weight: 650; font-size: 0.97rem; cursor: pointer; text-decoration: none; transition: transform 0.08s ease, background 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease; -webkit-tap-highlight-color: transparent; }
.cc-btn:hover:not(:disabled) { background: var(--panel-2); border-color: var(--ink-2); }
.cc-btn:active:not(:disabled) { transform: translateY(1px); }
.cc-btn:disabled { opacity: 0.5; cursor: default; }
.cc-btn:focus-visible, .cc-link:focus-visible, .cc-field:focus-visible, .cc-hand-card:focus-visible, .cc-suit:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
.cc-btn[data-variant="primary"] { background: var(--accent); color: var(--on-accent); border-color: var(--accent); box-shadow: 0 6px 18px rgba(15, 23, 42, 0.22); }
.cc-btn[data-variant="primary"]:hover:not(:disabled) { background: var(--accent); filter: brightness(1.12); }
.cc-btn[data-variant="danger"] { background: var(--err-bg); color: var(--err-ink); border-color: transparent; }
.cc-btn[data-variant="ghost"] { background: transparent; border-color: transparent; color: var(--ink-2); }
.cc-btn[data-variant="gold"] { background: var(--gold); color: #3a2a00; border-color: transparent; }
.cc-btn[aria-pressed="true"][data-variant="gold"] { box-shadow: 0 0 0 3px color-mix(in srgb, var(--gold) 40%, transparent); }
.cc-btn[data-size="sm"] { min-height: 38px; padding: 0 14px; font-size: 0.88rem; border-radius: 11px; }
.cc-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
@media (max-width: 420px) { .cc-actions { grid-template-columns: 1fr; } }
.cc-link { background: none; border: 0; padding: 4px 2px; color: var(--muted); font: inherit; font-size: 0.9rem; cursor: pointer; text-decoration: underline; text-underline-offset: 3px; }
.cc-link:hover { color: var(--ink); }
.cc-field { width: 100%; min-height: 46px; padding: 0 14px; border-radius: 12px; border: 1px solid var(--line-strong); background: var(--panel-2); color: var(--ink); font: inherit; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.88rem; }
.cc-label { font-size: 0.78rem; font-weight: 650; color: var(--muted); }

.cc-pill { display: inline-flex; align-items: center; gap: 8px; padding: 6px 12px; border-radius: 999px; border: 1px solid var(--line); background: var(--panel); font-size: 0.78rem; font-weight: 650; color: var(--ink-2); }
.cc-pill::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: var(--ok); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 22%, transparent); }
.cc-pill[data-state="reconnecting"]::before { background: #e8a200; box-shadow: 0 0 0 3px color-mix(in srgb, #e8a200 25%, transparent); animation: cc-blink 1.1s ease-in-out infinite; }
.cc-pill[data-state="idle"]::before { background: var(--muted); box-shadow: none; }

.cc-banner { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 11px 14px; border-radius: 14px; font-size: 0.9rem; font-weight: 550; }
.cc-banner[data-tone="warn"] { background: var(--warn-bg); color: var(--warn-ink); }
.cc-banner[data-tone="err"] { background: var(--err-bg); color: var(--err-ink); }
.cc-banner button { appearance: none; border: 0; background: transparent; color: inherit; font: inherit; font-weight: 700; cursor: pointer; padding: 2px 6px; }

.cc-spinner { width: 30px; height: 30px; border-radius: 50%; border: 3px solid var(--line); border-top-color: var(--ink); animation: cc-spin 0.8s linear infinite; }
.cc-code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 2rem; font-weight: 800; letter-spacing: 0.3em; padding: 12px 8px 12px 20px; border-radius: 14px; background: var(--panel-2); border: 1px dashed var(--line-strong); }

/* ── Playing cards ── */
.cc-pcard { position: relative; width: var(--card-w); height: var(--card-h); flex: none; border-radius: 9px; background: var(--card); border: 1px solid var(--card-line); color: var(--card-ink); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18), 0 6px 14px rgba(0, 0, 0, 0.14); font-weight: 800; user-select: none; -webkit-user-select: none; }
.cc-pcard[data-red="true"] { color: var(--card-red); }
.cc-corner { position: absolute; top: 5px; left: 6px; display: flex; flex-direction: column; align-items: center; line-height: 1; font-size: calc(var(--card-w) * 0.27); letter-spacing: -0.04em; }
.cc-corner span:last-child { font-size: calc(var(--card-w) * 0.24); margin-top: 1px; }
.cc-corner[data-flip="true"] { top: auto; left: auto; right: 6px; bottom: 5px; transform: rotate(180deg); }
.cc-pip { position: absolute; inset: 0; display: grid; place-items: center; font-size: calc(var(--card-w) * 0.6); line-height: 1; padding-top: 4px; pointer-events: none; }
.cc-joker-face { position: absolute; inset: 0; display: grid; place-items: center; text-align: center; font-size: calc(var(--card-w) * 0.5); line-height: 1; }
.cc-joker-face small { display: block; font-size: calc(var(--card-w) * 0.15); letter-spacing: 0.18em; margin-top: 4px; font-weight: 800; }
.cc-pcard[data-back="true"] { background: linear-gradient(145deg, var(--back-1), var(--back-2)); border-color: rgba(255, 255, 255, 0.5); }
.cc-pcard[data-back="true"]::after { content: ""; position: absolute; inset: 6px; border-radius: 5px; border: 1.5px solid var(--back-pattern); background: repeating-linear-gradient(45deg, var(--back-pattern) 0 2px, transparent 2px 7px); }
.cc-pcard[data-size="sm"] { --card-w: 30px; --card-h: 42px; border-radius: 5px; }
.cc-pcard[data-size="sm"] .cc-corner, .cc-pcard[data-size="sm"] .cc-pip { display: none; }

.cc-hand { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; padding: 6px 0 2px; }
.cc-hand-card { appearance: none; border: 0; padding: 0; margin: 0; background: transparent; border-radius: 10px; cursor: pointer; transition: transform 0.14s ease, filter 0.2s ease; -webkit-tap-highlight-color: transparent; }
.cc-hand-card[data-playable="true"]:hover, .cc-hand-card[data-playable="true"]:focus-visible { transform: translateY(-10px); }
.cc-hand-card[data-playable="true"] .cc-pcard { box-shadow: 0 0 0 2px color-mix(in srgb, var(--gold) 90%, transparent), 0 8px 18px rgba(0, 0, 0, 0.22); }
.cc-hand-card[data-playable="false"] { cursor: default; }
.cc-hand-card[data-playable="false"] .cc-pcard { filter: saturate(0.6) brightness(0.86); }
.cc-hand-card[data-chosen="true"] { transform: translateY(-14px); }

/* ── The table ── */
.cc-table { display: flex; flex-direction: column; gap: 14px; padding: 16px; border-radius: 24px; background: radial-gradient(120% 140% at 50% 0%, var(--felt-1), var(--felt-2)); border: 1px solid var(--felt-edge); box-shadow: inset 0 0 0 4px rgba(255, 255, 255, 0.05), var(--shadow); color: var(--felt-ink); }
.cc-opponents { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
.cc-opp { position: relative; display: flex; align-items: center; gap: 10px; padding: 10px 12px; min-width: 0; border-radius: 16px; background: rgba(0, 0, 0, 0.2); border: 1px solid rgba(255, 255, 255, 0.12); overflow: hidden; transition: border-color 0.2s, box-shadow 0.2s; }
.cc-opp[data-active="true"] { border-color: var(--gold); box-shadow: 0 0 0 3px color-mix(in srgb, var(--gold) 28%, transparent); }
.cc-opp[data-offline="true"] { opacity: 0.55; }
.cc-opp-info { min-width: 0; flex: 1; }
.cc-opp-name { font-weight: 700; font-size: 0.95rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cc-opp-tag { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: 0.72rem; font-weight: 650; letter-spacing: 0.04em; text-transform: uppercase; opacity: 0.8; }
.cc-opp-tag[data-tone="turn"] { color: var(--gold); opacity: 1; }
.cc-opp-count { margin-left: auto; display: inline-flex; align-items: center; gap: 6px; font-weight: 800; font-variant-numeric: tabular-nums; }
.cc-badge { opacity: 1; display: inline-block; padding: 1px 7px; border-radius: 999px; font-size: 0.68rem; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase; background: var(--gold); color: #3a2a00; }
.cc-piles { display: flex; align-items: center; justify-content: center; gap: 28px; padding: 6px 0; }
.cc-pile { display: flex; flex-direction: column; align-items: center; gap: 8px; }
.cc-pile-label { font-size: 0.74rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; opacity: 0.85; }
.cc-chips { display: flex; flex-wrap: wrap; justify-content: center; gap: 6px; min-height: 26px; }
.cc-chip { display: inline-flex; align-items: center; gap: 5px; padding: 3px 10px; border-radius: 999px; font-size: 0.8rem; font-weight: 750; background: rgba(0, 0, 0, 0.28); border: 1px solid rgba(255, 255, 255, 0.18); }
.cc-chip[data-tone="alert"] { background: var(--gold); color: #3a2a00; border-color: transparent; }
.cc-chip[data-red="true"] .cc-chip-suit { color: #ff8d9a; }
.cc-play-in { animation: cc-play 0.3s ease-out both; }

.cc-turn { display: flex; align-items: center; justify-content: center; gap: 10px; min-height: 30px; font-weight: 700; font-size: 1.05rem; letter-spacing: -0.01em; text-align: center; }
.cc-turn-dot { width: 12px; height: 12px; border-radius: 50%; background: var(--gold); box-shadow: 0 0 0 4px color-mix(in srgb, var(--gold) 28%, transparent); flex: none; }
.cc-turn[data-mine="true"] .cc-turn-dot { animation: cc-pulse 1.4s ease-in-out infinite; }
.cc-feed { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 2px; align-items: center; font-size: 0.84rem; opacity: 0.9; min-height: 20px; }
.cc-feed li:last-child { font-weight: 700; }

.cc-me { display: flex; flex-direction: column; gap: 10px; padding: 14px 14px 10px; border-radius: 20px; background: var(--panel); border: 1px solid var(--line); box-shadow: var(--shadow); }
.cc-me-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.cc-me-title { font-weight: 750; letter-spacing: -0.01em; }
.cc-suits { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
.cc-suit { appearance: none; min-height: 52px; border-radius: 12px; border: 1px solid var(--line-strong); background: var(--panel-2); font: inherit; font-size: 1.7rem; cursor: pointer; color: var(--card-ink); }
.cc-suit[data-red="true"] { color: var(--card-red); }
.cc-suit:hover { background: var(--panel); border-color: var(--ink-2); }
.cc-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.cc-toolbar-group { display: flex; align-items: center; gap: 8px; }
.cc-note { text-align: center; color: var(--muted); font-size: 0.88rem; }

/* ── Result ── */
.cc-result { align-items: center; text-align: center; gap: 8px; padding: 26px 22px; animation: cc-rise 0.38s ease-out both; }
.cc-result h2 { font-size: 1.7rem; letter-spacing: -0.02em; font-weight: 800; }
.cc-result[data-verdict="win"] { border-color: color-mix(in srgb, var(--ok) 55%, var(--line)); }
.cc-result[data-verdict="win"] h2 { color: var(--ok); }
.cc-result .cc-actions { width: 100%; margin-top: 8px; }

/* ── Landing ── */
.cc-fan { display: flex; justify-content: center; padding: 10px 0 4px; }
.cc-fan .cc-pcard { margin-left: -18px; transform-origin: 50% 120%; }
.cc-fan .cc-pcard:first-child { margin-left: 0; }

/* ── Motion ── */
@keyframes cc-spin { to { transform: rotate(360deg); } }
@keyframes cc-blink { 50% { opacity: 0.35; } }
@keyframes cc-pulse { 50% { transform: scale(1.22); } }
@keyframes cc-rise { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
@keyframes cc-play { from { opacity: 0; transform: translateY(-16px) scale(1.08) rotate(-4deg); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) {
  .cc-root *, .cc-root *::before, .cc-root *::after { animation-duration: 0.001s !important; animation-iteration-count: 1 !important; transition-duration: 0.001s !important; }
}
`;
