/**
 * Drawing maths for the range view. Pure. The package decides what happens; this only turns numbers into pixels.
 * The client may use Math.atan2 / tan here: nothing in this file can change a score.
 */
import { EYE_HEIGHT, TARGET_RADIUS } from '@beta-gamer/archery';
import type { Scene } from '@beta-gamer/archery';

const RAD = Math.PI / 180;

/** The face view shows the target plane: x from -4 to 4 m and y from -3 to 5 m around the target centre. */
export const FACE = { x0: -4, x1: 4, y0: -3, y1: 5, w: 8, h: 8 } as const;

/** Aim angles that point straight at a spot on the target plane (metres, relative to the target centre). It ignores drop and wind. */
export function anglesToSpot(scene: Scene, dx: number, dy: number): { yawDeg: number; pitchDeg: number } {
  const yaw = Math.atan2(scene.targetX + dx, scene.distance) / RAD;
  const pitch = Math.atan2(scene.targetHeight + dy - EYE_HEIGHT, scene.distance) / RAD;
  return { yawDeg: yaw, pitchDeg: pitch };
}
/** Where on the target plane (metres, relative to the target centre) a launch angle points. */
export function spotOfAngles(scene: Scene, yawDeg: number, pitchDeg: number): { dx: number; dy: number } {
  return {
    dx: scene.distance * Math.tan(yawDeg * RAD) - scene.targetX,
    dy: EYE_HEIGHT + scene.distance * Math.tan(pitchDeg * RAD) - scene.targetHeight,
  };
}
/** Metres on the face to SVG user units (viewBox 0 0 800 800; y grows downward). */
export function toSvg(dx: number, dy: number): { x: number; y: number } {
  return { x: ((dx - FACE.x0) / FACE.w) * 800, y: ((FACE.y1 - dy) / FACE.h) * 800 };
}
export function fromSvg(x: number, y: number): { dx: number; dy: number } {
  return { dx: FACE.x0 + (x / 800) * FACE.w, dy: FACE.y1 - (y / 800) * FACE.h };
}
export const FACE_RADIUS_SVG = (TARGET_RADIUS / FACE.w) * 800;

/** Side view of the flight: distance (z) along x, height (y) up. Scales to the scene's distance. */
export function sideScale(scene: Scene, width = 800, height = 260) {
  const maxY = 8;
  return {
    x: (z: number) => 20 + (z / (scene.distance * 1.08)) * (width - 40),
    y: (y: number) => height - 20 - (Math.min(y, maxY) / maxY) * (height - 40),
  };
}

/** Point on a path (rows of [t, x, y, z]) at time t, by straight-line interpolation. */
export function pathAt(path: number[][], t: number): { x: number; y: number; z: number; i: number } {
  if (path.length === 0) return { x: 0, y: 0, z: 0, i: 0 };
  if (t <= path[0]![0]!) return { x: path[0]![1]!, y: path[0]![2]!, z: path[0]![3]!, i: 0 };
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!, b = path[i]!;
    if (t <= b[0]!) {
      const f = (t - a[0]!) / Math.max(1e-9, b[0]! - a[0]!);
      return { x: a[1]! + (b[1]! - a[1]!) * f, y: a[2]! + (b[2]! - a[2]!) * f, z: a[3]! + (b[3]! - a[3]!) * f, i };
    }
  }
  const l = path[path.length - 1]!;
  return { x: l[1]!, y: l[2]!, z: l[3]!, i: path.length - 1 };
}
