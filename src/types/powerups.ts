export enum PowerUpType {
  COIN = 'coin',
  MAGNET = 'magnet',
  JUMP_BOOST = 'jump_boost',
  SLOW_MOTION = 'slow_motion',
  SCORE_MULTIPLIER = 'score_multiplier',
  SHIELD = 'shield',
}

export interface PowerUp {
  id: number;
  type: PowerUpType;
  lane: number; // 0, 1, or 2
  z: number;
  y: number;
  collected: boolean;
  duration?: number; // Duration in seconds (for timed power-ups)
  value?: number; // Value for coins or multiplier strength
}

export interface ActivePowerUp {
  type: PowerUpType;
  timeRemaining: number; // seconds
  value?: number; // multiplier value or other numeric data
}

export const POWERUP_CONFIG = {
  [PowerUpType.COIN]: {
    color: '#ffd700',
    icon: '🪙',
    name: 'Coin',
    description: 'Collect for points',
    scoreValue: 50,
    duration: 0, // Instant effect
  },
  [PowerUpType.MAGNET]: {
    color: '#ff6ec7',
    icon: '🧲',
    name: 'Magnet',
    description: 'Auto-collect nearby coins',
    duration: 10, // 10 seconds
    magnetRadius: 3, // units
  },
  [PowerUpType.JUMP_BOOST]: {
    color: '#00ffff',
    icon: '⬆️',
    name: 'Jump Boost',
    description: 'Jump higher for 15 seconds',
    duration: 15,
    jumpMultiplier: 1.8,
  },
  [PowerUpType.SLOW_MOTION]: {
    color: '#9370db',
    icon: '⏱️',
    name: 'Slow Motion',
    description: 'Slow down time for 8 seconds',
    duration: 8,
    speedMultiplier: 0.5, // 50% speed
  },
  [PowerUpType.SCORE_MULTIPLIER]: {
    color: '#ff4500',
    icon: '✖️',
    name: '2x Score',
    description: 'Double points for 12 seconds',
    duration: 12,
    multiplier: 2,
  },
  [PowerUpType.SHIELD]: {
    color: '#00ff00',
    icon: '🛡️',
    name: 'Shield',
    description: 'Protect from one collision',
    duration: 20,
    hits: 1, // Number of hits it can absorb
  },
} as const;
