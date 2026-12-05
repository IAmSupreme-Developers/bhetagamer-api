'use client';

import { useId, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';
import { mirrorColumn } from '@beta-gamer/connect4';
import type { Cell, Disc } from '@beta-gamer/connect4';

/** One board cell is 100 SVG units wide; a disc has radius 40. Everything is drawn in these units and scales with CSS. */
const U = 100;
const R = 40;
const CORNER = 24;
/** Height of the strip above the frame where the ghost disc hovers and where a dropped disc starts to fall. */
const HEAD = 72;
/** Centre of a disc standing in that strip. */
const HEAD_CENTRE = 30;

export interface BoardProps {
  rows: number;
  cols: number;
  cells: readonly Cell[];
  /** Columns that can be clicked right now. */
  playable: readonly number[];
  /** The cells of the winning line, from the package's status(). */
  winningCells: readonly number[] | null;
  /** Board index of the newest disc (gets a small marker). */
  lastMove: number | null;
  /** The disc to animate falling. Give each new drop a new `seq`. */
  drop: { index: number; disc: Disc; seq: number } | null;
  /** The cell holding a move that was sent but is not confirmed yet. */
  pendingIndex?: number | null;
  /** The disc shown hovering over the chosen column. */
  ghost?: Disc | null;
  /** Left-handed layout: column 0 on the right. Uses the package's mirrorColumn. */
  mirrored?: boolean;
  /** Draw only (no column buttons): for the home page. */
  decorative?: boolean;
  onDrop?: (column: number) => void;
  label?: string;
}

/** The blue frame: one path with a round hole per cell (even-odd fill). It starts HEAD units down, leaving a strip above for the hovering disc. */
export function framePath(rows: number, cols: number): string {
  const w = cols * U;
  const h = rows * U;
  const r = CORNER;
  let d = `M${r},${HEAD} h${w - 2 * r} a${r},${r} 0 0 1 ${r},${r} v${h - 2 * r} a${r},${r} 0 0 1 -${r},${r} h-${w - 2 * r} a${r},${r} 0 0 1 -${r},-${r} v-${h - 2 * r} a${r},${r} 0 0 1 ${r},-${r} z`;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const cx = col * U + U / 2;
      const cy = HEAD + row * U + U / 2;
      d += ` M${cx - R},${cy} a${R},${R} 0 1,0 ${2 * R},0 a${R},${R} 0 1,0 -${2 * R},0 z`;
    }
  }
  return d;
}

function DiscArt({ disc, gid }: { disc: Disc; gid: string }) {
  return (
    <>
      <circle r={R} fill={`url(#${gid}-${disc})`} />
      <circle r={R * 0.66} fill="none" stroke={disc === 'red' ? 'rgba(90,0,15,0.28)' : 'rgba(120,70,0,0.26)'} strokeWidth="3" />
      <circle r={R * 0.66} fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="1.5" transform="translate(-1.5,-1.5)" />
    </>
  );
}

/** Where the line through the winning cells starts and ends: the lowest and highest index of any straight line. */
function strikeEnds(cells: readonly number[], cols: number, visualCol: (c: number) => number) {
  const sorted = cells.slice().sort((a, b) => a - b);
  const at = (i: number) => ({ x: visualCol(i % cols) * U + U / 2, y: HEAD + Math.floor(i / cols) * U + U / 2 });
  return { a: at(sorted[0]), b: at(sorted[sorted.length - 1]) };
}

export function Board({
  rows, cols, cells, playable, winningCells, lastMove, drop, pendingIndex = null, ghost = null, mirrored = false, decorative = false, onDrop, label = 'Connect 4 board',
}: BoardProps) {
  const gid = useId().replace(/:/g, '');
  const [hover, setHover] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const [kbd, setKbd] = useState(Math.floor((cols - 1) / 2));
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  // Visual column <-> board column. Mirroring is its own inverse, so one function does both.
  const flip = (c: number) => (mirrored ? mirrorColumn(c, cols) : c);
  const playableSet = new Set(playable);
  const winSet = new Set(winningCells ?? []);
  const won = winSet.size > 0;

  const activeVisual = hover ?? focused;
  const ghostVisual = ghost && activeVisual !== null && playableSet.has(flip(activeVisual)) ? activeVisual : null;

  let red = 0;
  let yellow = 0;
  cells.forEach((c) => { if (c === 'red') red++; else if (c === 'yellow') yellow++; });
  const lastDisc = lastMove !== null ? cells[lastMove] : null;
  const summary = `${red} red and ${yellow} yellow discs.${lastDisc && lastMove !== null ? ` Last move: ${lastDisc} in column ${flip(lastMove % cols) + 1}.` : ''}${won ? ' There is a winning line.' : ''}`;

  const focusColumn = (v: number) => {
    const n = Math.max(0, Math.min(cols - 1, v));
    setKbd(n);
    buttons.current[n]?.focus();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (decorative) return;
    const here = focused ?? kbd;
    if (e.key === 'ArrowLeft') { e.preventDefault(); focusColumn(here - 1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); focusColumn(here + 1); }
    else if (e.key === 'Home') { e.preventDefault(); focusColumn(0); }
    else if (e.key === 'End') { e.preventDefault(); focusColumn(cols - 1); }
    else if (/^[1-9]$/.test(e.key) && Number(e.key) <= cols) {
      const v = Number(e.key) - 1;
      focusColumn(v);
      if (playableSet.has(flip(v))) onDrop?.(flip(v));
    }
  };

  const ghostX = ghostVisual !== null ? ghostVisual * U + U / 2 : 0;

  return (
    <div className="c4-boardwrap" style={{ aspectRatio: `${cols * U} / ${HEAD + rows * U}` }} role={decorative ? 'img' : 'group'} aria-label={decorative ? 'A Connect 4 board in the middle of a game' : label} onKeyDown={onKeyDown}>
      <svg className="c4-board" data-won={won ? 'true' : undefined} viewBox={`0 0 ${cols * U} ${HEAD + rows * U}`} aria-hidden="true" focusable="false">
        <defs>
          <radialGradient id={`${gid}-red`} cx="36%" cy="32%" r="78%">
            <stop offset="0%" stopColor="var(--red-1)" />
            <stop offset="55%" stopColor="var(--red-2)" />
            <stop offset="100%" stopColor="var(--red-3)" />
          </radialGradient>
          <radialGradient id={`${gid}-yellow`} cx="36%" cy="32%" r="78%">
            <stop offset="0%" stopColor="var(--yellow-1)" />
            <stop offset="55%" stopColor="var(--yellow-2)" />
            <stop offset="100%" stopColor="var(--yellow-3)" />
          </radialGradient>
          <linearGradient id={`${gid}-board`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--board-1)" />
            <stop offset="100%" stopColor="var(--board-2)" />
          </linearGradient>
        </defs>

        {/* What shows through an empty hole. */}
        <rect x="0" y={HEAD} width={cols * U} height={rows * U} rx={CORNER} fill="var(--well)" />

        {/* Discs sit behind the frame, so a falling disc is seen through the holes. */}
        {cells.map((disc, i) => {
          if (!disc) return null;
          const row = Math.floor(i / cols);
          const cx = flip(i % cols) * U + U / 2;
          const cy = HEAD + row * U + U / 2;
          const dropping = drop !== null && drop.index === i;
          return (
            <g key={dropping ? `${i}-${drop.seq}` : i} transform={`translate(${cx},${cy})`}>
              <g
                className={dropping ? 'c4-disc c4-disc-drop' : 'c4-disc'}
                data-disc={disc}
                data-win={winSet.has(i) ? 'true' : undefined}
                data-last={lastMove === i ? 'true' : undefined}
                data-pending={pendingIndex === i ? 'true' : undefined}
                style={dropping ? ({ ['--fall' as string]: row + (HEAD + U / 2 - HEAD_CENTRE) / U } as CSSProperties) : undefined}
              >
                <circle className="c4-halo" r={R + 7} fill="none" stroke="#fff" strokeWidth="5" />
                <DiscArt disc={disc} gid={gid} />
                <circle className="c4-mark" r="6" fill="rgba(255,255,255,0.92)" />
              </g>
            </g>
          );
        })}

        <path className="c4-frame" d={framePath(rows, cols)} fillRule="evenodd" fill={`url(#${gid}-board)`} />
        <path d={framePath(rows, cols)} fillRule="evenodd" fill="none" stroke="rgba(255,255,255,0.16)" strokeWidth="2" />

        {won && winningCells ? (() => {
          const { a, b } = strikeEnds(winningCells, cols, flip);
          return <line className="c4-strike" x1={a.x} y1={a.y} x2={b.x} y2={b.y} pathLength={1} stroke="#fff" strokeWidth="9" strokeLinecap="round" opacity="0.92" />;
        })() : null}

        {ghost && ghostVisual !== null ? (
          <g transform={`translate(${ghostX},${HEAD_CENTRE})`}>
            <g className="c4-ghost" opacity="0.9"><DiscArt disc={ghost} gid={gid} /></g>
          </g>
        ) : null}
      </svg>

      {decorative ? null : (
        <div className="c4-cols" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}>
          {Array.from({ length: cols }, (_, v) => {
            const col = flip(v);
            const can = playableSet.has(col);
            const full = cells[col] !== null; // the top cell of the column is taken
            return (
              <button
                key={v}
                ref={(el) => { buttons.current[v] = el; }}
                type="button"
                className="c4-col"
                data-playable={can ? 'true' : 'false'}
                data-kbd={focused === v ? 'true' : undefined}
                tabIndex={v === kbd ? 0 : -1}
                aria-label={`Column ${v + 1}${full ? ', full' : ''}`}
                aria-disabled={can ? undefined : true}
                onMouseEnter={() => setHover(v)}
                onMouseLeave={() => setHover((h) => (h === v ? null : h))}
                onFocus={() => { setFocused(v); setKbd(v); }}
                onBlur={() => setFocused((f) => (f === v ? null : f))}
                onClick={() => { if (can) onDrop?.(col); }}
              />
            );
          })}
        </div>
      )}
      <p className="c4-sr" aria-live="polite">{summary}</p>
    </div>
  );
}
