import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Circle, G, Polygon, Rect, Text as SvgText } from 'react-native-svg';
import { LudoColor, LudoGameState, LudoRules, LudoToken } from '../hooks/useLudoGame';

/**
 * Renders beta-gamer's own Ludo state (see
 * src/lib/games/ludo/LUDO_TENANT_INTEGRATION.md in the beta-gamer repo
 * for the full contract this is built against). The server only ever
 * sends numeric `position`s — this file owns the ENTIRE visual mapping
 * from those numbers to screen coordinates; nothing here needs to
 * match beta-gamer's own internal board art, only be internally
 * consistent (same number always draws in the same spot).
 *
 * Board is a classic 15x15 Ludo layout: 4 home quadrants (6x6 corners),
 * a 52-cell outer ring shared by all colors, each color's own 5-cell
 * home stretch, and a 3x3 center. The ring is built by rotating one
 * hand-placed 13-cell "red arm" by 90° three times — turn order is
 * red→blue→yellow→green (fixed by the platform), so this rotation
 * order must match, and does (confirmed against LUDO_COLORS in
 * beta-gamer's own rules.ts).
 */

const GRID = 15;

const rotate90 = ([r, c]: [number, number]): [number, number] => [c, GRID - 1 - r];

const RED_ARM: [number, number][] = [
  [6, 1], [6, 2], [6, 3], [6, 4], [6, 5],
  [5, 6], [4, 6], [3, 6], [2, 6], [1, 6],
  [0, 6], [0, 7], [0, 8],
];

function buildRing(): [number, number][] {
  const ring: [number, number][] = [];
  let arm = RED_ARM;
  for (let i = 0; i < 4; i++) {
    ring.push(...arm);
    arm = arm.map(rotate90) as [number, number][];
  }
  return ring;
}

// 52 cells: red 0-12, blue 13-25, yellow 26-38, green 39-51 — matches
// the platform's fixed entry offsets (0/13/26/39) exactly.
const RING = buildRing();

const STRETCH: Record<LudoColor, [number, number][]> = {
  red: [[7, 1], [7, 2], [7, 3], [7, 4], [7, 5]],
  blue: [[1, 7], [2, 7], [3, 7], [4, 7], [5, 7]],
  yellow: [[7, 13], [7, 12], [7, 11], [7, 10], [7, 9]],
  green: [[13, 7], [12, 7], [11, 7], [10, 7], [9, 7]],
};

const CENTER: [number, number] = [7, 7];

const HOME_SLOTS: Record<LudoColor, [number, number][]> = {
  red: [[2, 2], [2, 3], [3, 2], [3, 3]],
  blue: [[2, 11], [2, 12], [3, 11], [3, 12]],
  yellow: [[11, 11], [11, 12], [12, 11], [12, 12]],
  green: [[11, 2], [11, 3], [12, 2], [12, 3]],
};

const COLOR_HEX: Record<LudoColor, string> = {
  red: '#E53935',
  blue: '#1E88E5',
  yellow: '#FBC02D',
  green: '#43A047',
};

const COLOR_LIGHT: Record<LudoColor, string> = {
  red: '#FFCDD2',
  blue: '#BBDEFB',
  yellow: '#FFF9C4',
  green: '#C8E6C9',
};

function cellForToken(token: LudoToken): [number, number] | null {
  if (token.position === -1) return null; // caller uses HOME_SLOTS instead
  if (token.position >= 0 && token.position <= 51) return RING[token.position];
  if (token.position >= 52 && token.position <= 56) return STRETCH[token.color][token.position - 52];
  return CENTER; // 57 — finished
}

interface LudoBoardProps {
  gameState: LudoGameState | null;
  rules: LudoRules | null;
  myColor: LudoColor | null;
  movableTokens: string[];
  onTokenPress: (tokenId: string) => void;
}

const HOME_ORIGIN: Record<LudoColor, [number, number]> = {
  red: [0, 0],
  blue: [0, 9],
  yellow: [9, 9],
  green: [9, 0],
};

export default function LudoBoard({ gameState, rules, myColor, movableTokens, onTokenPress }: LudoBoardProps) {
  const safeCells = useMemo(() => {
    const set = new Set<string>();
    (rules?.safeSquares ?? []).forEach((pos) => {
      const cell = RING[pos];
      if (cell) set.add(`${cell[0]},${cell[1]}`);
    });
    return set;
  }, [rules]);

  // Group tokens by the cell they currently occupy so stacked tokens
  // (2+ on the same square) can be nudged apart instead of overlapping.
  const tokensByCell = useMemo(() => {
    const map = new Map<string, LudoToken[]>();
    for (const player of gameState?.players ?? []) {
      for (const token of player.tokens) {
        if (token.position === -1) continue;
        const cell = cellForToken(token);
        if (!cell) continue;
        const key = `${cell[0]},${cell[1]}`;
        if (!map.has(key)) map.set(key, []);
        map.get(key)!.push(token);
      }
    }
    return map;
  }, [gameState]);

  const colors: LudoColor[] = ['red', 'blue', 'yellow', 'green'];

  return (
    <View style={styles.wrap}>
      <Svg viewBox={`0 0 ${GRID} ${GRID}`} width="100%" height="100%">
        {colors.map((color) => {
          const [oy, ox] = HOME_ORIGIN[color];
          return (
            <G key={`home-${color}`}>
              <Rect x={ox} y={oy} width={6} height={6} fill={COLOR_HEX[color]} />
              <Rect x={ox + 1} y={oy + 1} width={4} height={4} fill="#ffffff" />
              {HOME_SLOTS[color].map(([r, c], i) => (
                <Circle key={i} cx={c + 0.5} cy={r + 0.5} r={0.32} fill="none" stroke={COLOR_HEX[color]} strokeWidth={0.08} />
              ))}
            </G>
          );
        })}

        {RING.map(([r, c], i) => (
          <Rect
            key={`ring-${i}`}
            x={c}
            y={r}
            width={1}
            height={1}
            fill={safeCells.has(`${r},${c}`) ? '#F5F5DC' : '#ffffff'}
            stroke="#B0BEC5"
            strokeWidth={0.03}
          />
        ))}
        {RING.map(([r, c], i) =>
          safeCells.has(`${r},${c}`) ? (
            <SvgText key={`star-${i}`} x={c + 0.5} y={r + 0.68} fontSize={0.55} textAnchor="middle" fill="#9E9E9E">
              ★
            </SvgText>
          ) : null
        )}

        {colors.map((color) =>
          STRETCH[color].map(([r, c], i) => (
            <Rect key={`stretch-${color}-${i}`} x={c} y={r} width={1} height={1} fill={COLOR_LIGHT[color]} stroke="#B0BEC5" strokeWidth={0.03} />
          ))
        )}

        <Polygon points="6,6 9,6 7.5,7.5" fill={COLOR_HEX.blue} />
        <Polygon points="9,6 9,9 7.5,7.5" fill={COLOR_HEX.yellow} />
        <Polygon points="9,9 6,9 7.5,7.5" fill={COLOR_HEX.green} />
        <Polygon points="6,9 6,6 7.5,7.5" fill={COLOR_HEX.red} />

        {(gameState?.players ?? []).map((player) =>
          player.tokens.map((token) => {
            const isMovable = movableTokens.includes(token.id);
            let cx: number;
            let cy: number;
            if (token.position === -1) {
              const slot = HOME_SLOTS[token.color][token.index];
              cx = slot[1] + 0.5;
              cy = slot[0] + 0.5;
            } else {
              const cell = cellForToken(token)!;
              const key = `${cell[0]},${cell[1]}`;
              const stack = tokensByCell.get(key) ?? [token];
              const idx = stack.indexOf(token);
              const n = stack.length;
              const jitter = n > 1 ? 0.2 : 0;
              const angle = (idx / Math.max(n, 1)) * Math.PI * 2;
              cx = cell[1] + 0.5 + Math.cos(angle) * jitter;
              cy = cell[0] + 0.5 + Math.sin(angle) * jitter;
            }
            return (
              <G key={token.id} onPress={() => isMovable && onTokenPress(token.id)}>
                {isMovable && <Circle cx={cx} cy={cy} r={0.42} fill="none" stroke="#FFEB3B" strokeWidth={0.12} />}
                <Circle cx={cx} cy={cy} r={0.32} fill={COLOR_HEX[token.color]} stroke="#00000055" strokeWidth={0.04} />
                {token.color === myColor && <Circle cx={cx} cy={cy} r={0.1} fill="#ffffff" />}
              </G>
            );
          })
        )}
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { width: '100%', aspectRatio: 1, backgroundColor: '#ECEFF1', borderRadius: 8, overflow: 'hidden' },
});
