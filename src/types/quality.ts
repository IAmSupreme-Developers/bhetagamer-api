export type QualityLevel = 'low' | 'medium' | 'high';

export interface QualityConfig {
  label: string;
  description: string;
  dpr: [number, number];       // device pixel ratio range
  shadows: boolean;
  antialias: boolean;
  fogDistance: number;         // far fog distance
  wallSegments: number;        // how many side wall blocks
  lightSegments: number;       // how many ceiling lights
  obstacleDetail: number;      // geometry segments on obstacles
}

export const QUALITY_CONFIGS: Record<QualityLevel, QualityConfig> = {
  low: {
    label: '🟢 Low',
    description: 'Best for older/mobile devices',
    dpr: [0.5, 1],
    shadows: false,
    antialias: false,
    fogDistance: 30,
    wallSegments: 8,
    lightSegments: 2,
    obstacleDetail: 4,
  },
  medium: {
    label: '🟡 Medium',
    description: 'Balanced performance',
    dpr: [1, 1.5],
    shadows: false,
    antialias: false,
    fogDistance: 50,
    wallSegments: 14,
    lightSegments: 4,
    obstacleDetail: 6,
  },
  high: {
    label: '🔴 High',
    description: 'Best visuals, needs a good GPU',
    dpr: [1, 2],
    shadows: true,
    antialias: true,
    fogDistance: 70,
    wallSegments: 20,
    lightSegments: 6,
    obstacleDetail: 8,
  },
};

/** Heuristic auto-detect based on hardware concurrency, memory, and screen DPR */
export function detectQuality(): QualityLevel {
  if (typeof window === 'undefined') return 'medium';

  const cores  = navigator.hardwareConcurrency ?? 2;
  const memory = (navigator as any).deviceMemory ?? 2; // GB, Chrome only
  const dpr    = window.devicePixelRatio ?? 1;
  const mobile = /Mobi|Android/i.test(navigator.userAgent);

  const score = cores + memory + (mobile ? -3 : 0) + (dpr > 2 ? -1 : 0);

  if (score <= 4)  return 'low';
  if (score <= 8)  return 'medium';
  return 'high';
}
