/** Pip positions on a 3x3 grid for each face. */
const PIPS: Record<number, ReadonlyArray<readonly [number, number]>> = {
  1: [[1, 1]],
  2: [[0, 0], [2, 2]],
  3: [[0, 0], [1, 1], [2, 2]],
  4: [[0, 0], [2, 0], [0, 2], [2, 2]],
  5: [[0, 0], [2, 0], [1, 1], [0, 2], [2, 2]],
  6: [[0, 0], [2, 0], [0, 1], [2, 1], [0, 2], [2, 2]],
};

/** A die face. `value` null/undefined draws an empty die (nothing rolled yet). */
export function Die({ value, label }: { value?: number | null; label?: string }) {
  const pips = value ? PIPS[value] ?? [] : [];
  return (
    <svg className="ludo-die" viewBox="0 0 64 64" role="img" aria-label={label ?? (value ? `Die showing ${value}` : 'Die, not rolled yet')}>
      <rect x="2" y="2" width="60" height="60" rx="12" fill="var(--panel)" stroke="var(--ink)" strokeWidth="2" />
      {pips.map(([c, r], i) => <circle key={i} cx={16 + c * 16} cy={16 + r * 16} r="5" fill="var(--ink)" />)}
    </svg>
  );
}
