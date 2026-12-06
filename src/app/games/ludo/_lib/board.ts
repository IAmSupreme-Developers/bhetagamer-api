/**
 * Board geometry for the Ludo pages: pure functions, no React, no DOM.
 *
 * The package owns the numbering (position -1 = base, 0..51 = shared ring, 52..56 = home stretch, 57 = finished)
 * and a reference 15x15 layout (`cellFor`, `ringCell`, `LAYOUT_15`). Everything drawn here comes from those, so the
 * picture can never disagree with the rules. A client with its own art would replace this file and nothing else.
 */
import { LAYOUT_15, LUDO_COLORS, cellFor, isSafeSquare, ringCell, startCell } from '@beta-gamer/ludo';
import type { LudoColor, LudoRules, LudoState } from '@beta-gamer/ludo';

export const CELL = 40;
export const GRID = 15;
export const BOARD_PX = CELL * GRID;

export type CellKind = 'ring' | 'stretch';

export interface BoardCell {
  row: number;
  col: number;
  kind: CellKind;
  /** The colour a home-stretch cell belongs to, or the colour whose start cell this is. */
  color?: LudoColor;
  /** Ring cell number 0..51 (ring cells only). */
  ring?: number;
  /** Safe square: no capture here. */
  safe: boolean;
  /** This ring cell is a colour's start cell. */
  start: boolean;
}

/** Every track cell: the 52-cell ring and the four 5-cell home stretches. */
export function boardCells(rules: LudoRules): BoardCell[] {
  const cells: BoardCell[] = [];
  const startOf: Record<number, LudoColor> = {};
  for (const c of LUDO_COLORS) startOf[startCell(c)] = c;
  for (let i = 0; i < 52; i++) {
    const rc = ringCell(i)!;
    const starter = startOf[i];
    cells.push({ row: rc[0], col: rc[1], kind: 'ring', ring: i, safe: isSafeSquare(i, rules), start: starter !== undefined, color: starter });
  }
  for (const color of LUDO_COLORS) {
    for (let p = 52; p <= 56; p++) {
      const c = cellFor(color, p)!;
      cells.push({ row: c[0], col: c[1], kind: 'stretch', color, safe: false, start: false });
    }
  }
  return cells;
}

/** The four 6x6 corner areas where tokens wait. */
export function homeAreas(): { color: LudoColor; row: number; col: number; size: number }[] {
  return LUDO_COLORS.map(color => ({ color, row: LAYOUT_15.homeOrigin[color][0], col: LAYOUT_15.homeOrigin[color][1], size: 6 }));
}

export interface TokenSprite {
  id: string;
  color: LudoColor;
  index: number;
  position: number;
  /** Centre of the token in board pixels. */
  x: number;
  y: number;
  r: number;
  finished: boolean;
  /** Several tokens share this cell. */
  stacked: boolean;
}

const STACK_OFFSETS: ReadonlyArray<readonly [number, number]> = [[-0.22, -0.22], [0.22, -0.22], [-0.22, 0.22], [0.22, 0.22], [0, 0]];
/** Where finished tokens of each colour rest around the centre, so they do not hide each other. */
const CENTER_OFFSET: Record<LudoColor, readonly [number, number]> = { red: [-0.28, 0], blue: [0, -0.28], yellow: [0.28, 0], green: [0, 0.28] };

/** One sprite per token. Tokens on the same cell are spread so every one stays visible and clickable. */
export function tokenSprites(state: Pick<LudoState, 'players'>): TokenSprite[] {
  const byCell = new Map<string, { color: LudoColor; index: number; id: string; position: number; finished: boolean; row: number; col: number }[]>();
  for (const p of state.players) {
    for (const t of p.tokens) {
      const c = cellFor(p.color, t.position, t.index);
      if (!c) continue;
      const key = `${c[0]},${c[1]}`;
      const entry = { color: p.color, index: t.index, id: t.id, position: t.position, finished: t.finished, row: c[0], col: c[1] };
      const list = byCell.get(key);
      if (list) list.push(entry); else byCell.set(key, [entry]);
    }
  }
  const out: TokenSprite[] = [];
  for (const list of byCell.values()) {
    list.forEach((t, i) => {
      let dx = 0;
      let dy = 0;
      if (t.position === 57) {
        [dx, dy] = CENTER_OFFSET[t.color];
      } else if (list.length > 1) {
        [dx, dy] = STACK_OFFSETS[i % STACK_OFFSETS.length];
      }
      const small = t.position === 57 || list.length > 1;
      out.push({
        id: t.id, color: t.color, index: t.index, position: t.position,
        x: (t.col + 0.5 + dx) * CELL, y: (t.row + 0.5 + dy) * CELL,
        r: CELL * (small ? 0.27 : 0.36), finished: t.finished, stacked: list.length > 1,
      });
    }); 
  }
  return out;
}

export const COLOR_HEX: Record<LudoColor, { main: string; light: string }> = {
  red: { main: '#d93a3a', light: '#f6c8c8' },
  blue: { main: '#2f6fdb', light: '#c9dbf7' },
  yellow: { main: '#e0a800', light: '#f8e8a8' },
  green: { main: '#2e9d4f', light: '#c5ebd0' },
};
