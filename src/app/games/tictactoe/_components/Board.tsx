import type { Cell, Mark } from '@beta-gamer/tictactoe';

/** An X or an O, drawn as SVG so it stays sharp at any size and takes its colour from the theme. */
export function Glyph({ mark, pending = false }: { mark: Mark; pending?: boolean }) {
  return (
    <svg className="ttt-glyph" data-mark={mark} data-pending={pending ? 'true' : undefined} viewBox="0 0 100 100" aria-hidden="true" focusable="false">
      {mark === 'X' ? (
        <g stroke="currentColor" strokeWidth="12" strokeLinecap="round" fill="none">
          <line x1="22" y1="22" x2="78" y2="78" />
          <line x1="78" y1="22" x2="22" y2="78" />
        </g>
      ) : (
        <circle cx="50" cy="50" r="30" stroke="currentColor" strokeWidth="12" fill="none" />
      )}
    </svg>
  );
}

function cellLabel(index: number, value: Cell): string {
  const row = Math.floor(index / 3) + 1;
  const col = (index % 3) + 1;
  return `Row ${row}, column ${col}, ${value ?? 'empty'}`;
}

export interface BoardProps {
  cells: readonly Cell[];
  /** Cells that can be clicked right now. */
  playable: readonly number[];
  winningLine: readonly number[] | null;
  /** The cell holding a move that has been sent but not yet confirmed. */
  pendingCell?: number | null;
  /** The mark shown faintly when hovering a playable cell. */
  ghost?: Mark | null;
  onPlay: (cell: number) => void;
}

/**
 * Presentational 3x3 board. Cells stay focusable when they cannot be played (aria-disabled, not disabled) so a
 * screen reader can still walk the whole board and hear what is on it.
 */
export function Board({ cells, playable, winningLine, pendingCell = null, ghost = null, onPlay }: BoardProps) {
  const playableSet = new Set(playable);
  const winSet = new Set(winningLine ?? []);
  return (
    <div className="ttt-board" role="group" aria-label="Tic-tac-toe board">
      {cells.map((value, i) => {
        const canPlay = playableSet.has(i);
        return (
          <button
            key={i}
            type="button"
            className="ttt-cell"
            data-playable={canPlay ? 'true' : 'false'}
            data-win={winSet.has(i) ? 'true' : undefined}
            aria-label={cellLabel(i, value)}
            aria-disabled={canPlay ? undefined : true}
            onClick={() => { if (canPlay) onPlay(i); }}
          >
            {value ? <Glyph mark={value} pending={pendingCell === i} /> : null}
            {!value && canPlay && ghost ? <span className="ttt-ghost"><Glyph mark={ghost} /></span> : null}
          </button>
        );
      })}
      {winningLine && winningLine.length === 3 ? <Strike line={winningLine} /> : null}
    </div>
  );
}

/** A line through the three winning cells (the line itself comes from the shared package, never re-derived here). */
function Strike({ line }: { line: readonly number[] }) {
  const centre = (i: number) => ({ x: (i % 3) * 100 + 50, y: Math.floor(i / 3) * 100 + 50 });
  const a = centre(line[0]);
  const b = centre(line[2]);
  return (
    <svg className="ttt-strike" viewBox="0 0 300 300" aria-hidden="true" focusable="false">
      <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} />
    </svg>
  );
}
