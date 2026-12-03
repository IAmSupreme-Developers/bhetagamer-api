/**
 * Physics Map Configurations
 * Different physics settings for different tournament maps
 * All use the same kinematic equations, just different parameters!
 */

export enum PhysicsMapType {
  STANDARD = 'standard',
  MOON = 'moon',
  HEAVY_GRAVITY = 'heavy_gravity',
  UNDERWATER = 'underwater',
  SPACE_STATION = 'space_station',
  WIND_TUNNEL = 'wind_tunnel',
}

export interface PhysicsConfig {
  name: string;
  description: string;
  
  // Weight-based parameters
  playerWeight: number; // kg (affects jump height)
  
  // Gravity parameters
  baseGravity: number; // m/s²
  gravityScaleUp: number; // Multiplier when ascending (floatiness)
  gravityScaleDown: number; // Multiplier when descending (responsiveness)
  
  // Air resistance
  airResistance: number; // Coefficient (0-1, higher = more drag)
  
  // Jump parameters
  baseJumpVelocity: number; // m/s
  jumpForce: number; // N (Newtons)
  
  // Movement
  laneSwitchSpeed: number; // Exponential decay rate
  
  // Visual theme
  skyColor: string;
  groundColor: string;
  fogDensity: number;
}

/**
 * Pre-configured physics maps for different tournaments
 */
export const PHYSICS_MAPS: Record<PhysicsMapType, PhysicsConfig> = {
  
  // Classic balanced gameplay
  [PhysicsMapType.STANDARD]: {
    name: 'Standard City',
    description: 'Balanced physics for competitive play',
    playerWeight: 70, // kg (average human)
    baseGravity: -30,
    gravityScaleUp: 0.6, // Floaty ascent
    gravityScaleDown: 1.0, // Quick descent
    airResistance: 0.02,
    baseJumpVelocity: 12,
    jumpForce: 840, // 12 m/s * 70 kg
    laneSwitchSpeed: 8,
    skyColor: '#1a0a2e',
    groundColor: '#1a1a2e',
    fogDensity: 0.02,
  },

  // Low gravity, long air time
  [PhysicsMapType.MOON]: {
    name: 'Moon Base',
    description: 'Low gravity - float through the air!',
    playerWeight: 70,
    baseGravity: -5, // Moon gravity (~1/6 of Earth)
    gravityScaleUp: 0.8,
    gravityScaleDown: 0.9,
    airResistance: 0, // No atmosphere
    baseJumpVelocity: 8,
    jumpForce: 560,
    laneSwitchSpeed: 6, // Slower movement
    skyColor: '#000000',
    groundColor: '#3a3a3a',
    fogDensity: 0,
  },

  // High gravity, quick gameplay
  [PhysicsMapType.HEAVY_GRAVITY]: {
    name: 'Heavy Planet',
    description: 'High gravity - quick and responsive!',
    playerWeight: 70,
    baseGravity: -50, // 1.67x Earth gravity
    gravityScaleUp: 0.9,
    gravityScaleDown: 1.2, // Falls fast!
    airResistance: 0.01,
    baseJumpVelocity: 16, // Need more power to jump
    jumpForce: 1120,
    laneSwitchSpeed: 10, // Snappy movement
    skyColor: '#4a0e0e',
    groundColor: '#2a0a0a',
    fogDensity: 0.05,
  },

  // Drag-based physics
  [PhysicsMapType.UNDERWATER]: {
    name: 'Underwater Tunnel',
    description: 'High drag - floaty and slow',
    playerWeight: 50, // Buoyancy reduces effective weight
    baseGravity: -15, // Water resistance
    gravityScaleUp: 0.4, // Very floaty
    gravityScaleDown: 0.5,
    airResistance: 0.3, // High water drag
    baseJumpVelocity: 10,
    jumpForce: 500,
    laneSwitchSpeed: 5, // Slow lateral movement
    skyColor: '#0a2e4a',
    groundColor: '#0a1a2a',
    fogDensity: 0.1,
  },

  // Micro-gravity
  [PhysicsMapType.SPACE_STATION]: {
    name: 'Space Station',
    description: 'Near zero gravity - extreme hang time!',
    playerWeight: 70,
    baseGravity: -2, // Minimal gravity
    gravityScaleUp: 0.5,
    gravityScaleDown: 0.5,
    airResistance: 0,
    baseJumpVelocity: 5, // Small push goes far
    jumpForce: 350,
    laneSwitchSpeed: 4, // Drifty movement
    skyColor: '#0a0a1a',
    groundColor: '#2a2a3a',
    fogDensity: 0,
  },

  // Wind/air currents
  [PhysicsMapType.WIND_TUNNEL]: {
    name: 'Wind Tunnel',
    description: 'Variable wind resistance',
    playerWeight: 65,
    baseGravity: -25,
    gravityScaleUp: 0.3, // Wind holds you up
    gravityScaleDown: 1.1,
    airResistance: 0.15, // Variable wind
    baseJumpVelocity: 14,
    jumpForce: 910,
    laneSwitchSpeed: 12, // Wind assists movement
    skyColor: '#2a3a4a',
    groundColor: '#1a2a3a',
    fogDensity: 0.03,
  },
};

/**
 * Calculate effective physics values based on config
 */
export function calculatePhysics(config: PhysicsConfig, jumpBoostActive: boolean = false) {
  // All use the SAME kinematic equations:
  // v(t) = v₀ + at
  // s(t) = s₀ + v₀t + ½at²
  
  const jumpVelocity = (config.jumpForce / config.playerWeight) * (jumpBoostActive ? 1.8 : 1.0);
  
  // Air time calculation: t = 2v₀/g
  const airTimeEstimate = (2 * jumpVelocity) / Math.abs(config.baseGravity * config.gravityScaleUp);
  
  return {
    jumpVelocity,
    gravity: config.baseGravity,
    airTime: airTimeEstimate,
    config,
  };
}
