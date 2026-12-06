import { cellFor } from '@beta-gamer/ludo';
import type { LudoColor, LudoRules, LudoState } from '@beta-gamer/ludo';
import { BOARD_PX, CELL, COLOR_HEX, boardCells, homeAreas, tokenSprites } from '../_lib/board';

export interface BoardProps {
  state: Pick<LudoState, 'players'>;
  rules: LudoRules;
  /** Token ids that may be clicked now (highlighted). */
  movable?: readonly string[];
  onToken?: (tokenId: string) => void;
  /** A token whose move is in flight (drawn with a ring). */
  pendingTokenId?: string | null;
  label?: string;
}

const C = CELL;

/**
 * The board as one SVG. Everything drawn comes from the package's numbering through ../_lib/board: where a track cell is,
 * which cells are safe, where a token sits for any position. A client with its own art replaces this file only.
 */
export function Board({ state, rules, movable = [], onToken, pendingTokenId = null, label = 'Ludo board' }: BoardProps) {
  const cells = boardCells(rules);
  const sprites = tokenSprites(state);
  const live = new Set(movable);
  // Draw clickable tokens last so they are never hidden under a neighbour.
  const ordered = [...sprites].sort((a, b) => Number(live.has(a.id)) - Number(live.has(b.id)));
  const cx = 7.5 * C;
  const x0 = 6 * C;
  const x1 = 9 * C;

  return (
    <svg className="ludo-board" viewBox={`0 0 ${BOARD_PX} ${BOARD_PX}`} role="group" aria-label={label}>
      {homeAreas().map((a) => (
        <g key={a.color}>
          <rect x={a.col * C} y={a.row * C} width={6 * C} height={6 * C} fill={COLOR_HEX[a.color].main} />
          <rect x={(a.col + 1) * C} y={(a.row + 1) * C} width={4 * C} height={4 * C} rx={C * 0.5} fill="var(--board)" />
          {[0, 1, 2, 3].map((i) => {
            const slot = cellFor(a.color as LudoColor, -1, i)!;
            return <circle key={i} cx={(slot[1] + 0.5) * C} cy={(slot[0] + 0.5) * C} r={C * 0.4} fill={COLOR_HEX[a.color].light} />;
          })}
        </g>
      ))}

      {cells.map((c) => {
        const tinted = c.kind === 'stretch' || c.start;
        return (
          <g key={`${c.kind}-${c.color ?? ''}-${c.ring ?? ''}-${c.row}-${c.col}`}>
            <rect
              x={c.col * C} y={c.row * C} width={C} height={C}
              fill={tinted && c.color ? COLOR_HEX[c.color].light : 'var(--cell)'}
              stroke="var(--line)" strokeWidth={1}
            />
            {c.safe ? <text x={(c.col + 0.5) * C} y={(c.row + 0.5) * C + 6} textAnchor="middle" fontSize={C * 0.45} fill="var(--muted)" aria-hidden="true">★</text> : null}
          </g>
        );
      })}

      <polygon points={`${x0},${x0} ${x0},${x1} ${cx},${cx}`} fill={COLOR_HEX.red.main} />
      <polygon points={`${x0},${x0} ${x1},${x0} ${cx},${cx}`} fill={COLOR_HEX.blue.main} />
      <polygon points={`${x1},${x0} ${x1},${x1} ${cx},${cx}`} fill={COLOR_HEX.yellow.main} />
      <polygon points={`${x0},${x1} ${x1},${x1} ${cx},${cx}`} fill={COLOR_HEX.green.main} />

      {ordered.map((t) => {
        const isLive = live.has(t.id);
        const name = `${t.color} token ${t.index + 1}`;
        const click = isLive && onToken ? () => onToken(t.id) : undefined;
        return (
          <g
            key={t.id}
            className="ludo-token"
            data-movable={isLive ? 'true' : undefined}
            role={isLive ? 'button' : undefined}
            tabIndex={isLive ? 0 : undefined}
            aria-label={isLive ? `Move ${name}` : name}
            onClick={click}
            onKeyDown={click ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); click(); } } : undefined}
          >
            <title>{name}</title>
            {isLive || t.id === pendingTokenId ? <circle className="ludo-ring" cx={t.x} cy={t.y} r={t.r + 5} /> : null}
            <circle cx={t.x} cy={t.y} r={t.r} fill={COLOR_HEX[t.color].main} stroke="#ffffff" strokeWidth={2.5} />
            <circle cx={t.x} cy={t.y} r={t.r * 0.35} fill="#ffffff" opacity={0.85} />
          </g>
        );
      })}
    </svg>
  );
}
