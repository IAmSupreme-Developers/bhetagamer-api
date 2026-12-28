import type { ChessConfig, Clocks, Color } from './types';

export function startClocks(config: Pick<ChessConfig, 'initialMs'>): Clocks {
  return { white: config.initialMs, black: config.initialMs };
}

/**
 * The mover's clock after they took `elapsedMs` over a move. The time is passed in (the package never reads a clock). A move that
 * leaves the clock at zero or below FLAGS: the mover loses on time even though the move was legal and is on the board. A move that
 * does not flag gets the increment.
 */
export function afterMove(clocks: Clocks, mover: Color, elapsedMs: number, config: Pick<ChessConfig, 'incrementMs'>): { clocks: Clocks; flagged: boolean } {
  const left = Math.max(0, clocks[mover] - Math.max(0, elapsedMs));
  if (left <= 0) return { clocks: { ...clocks, [mover]: 0 }, flagged: true };
  return { clocks: { ...clocks, [mover]: left + config.incrementMs }, flagged: false };
}
