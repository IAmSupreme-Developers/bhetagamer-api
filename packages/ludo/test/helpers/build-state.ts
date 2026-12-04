// Hand-built canonical states for tests (the engine's initialState arrives in Stage 3).
import type { LudoColor, LudoState } from '../../src/types';

export interface BuildOpts {
  currentTurn?: number;
  dice?: number | null;
  rolled?: boolean;
  consecutiveSixes?: number;
  tokensPerPlayer?: number;
}

/** positions[i] lists token positions of player i; unlisted tokens stay in base. Player ids are p0, p1, ... */
export function buildState(colors: LudoColor[], positions: Record<number, number[]> = {}, o: BuildOpts = {}): LudoState {
  const n = o.tokensPerPlayer ?? 4;
  return {
    players: colors.map((color, i) => ({
      id: `p${i}`,
      color,
      tokens: Array.from({ length: n }, (_, j) => {
        const pos = positions[i]?.[j] ?? -1;
        return { id: `${color}_${j}`, color, index: j, position: pos, finished: pos === 57 };
      }),
    })),
    currentTurn: o.currentTurn ?? 0,
    dice: o.dice ?? null,
    rolled: o.rolled ?? (o.dice != null),
    consecutiveSixes: o.consecutiveSixes ?? 0,
    gameOver: false,
    winners: [],
  };
}
