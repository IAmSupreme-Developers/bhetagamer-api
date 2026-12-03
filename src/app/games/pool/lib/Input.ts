export interface MouseState {
  position: { x: number; y: number };
  left: { down: boolean; pressed: boolean };
  reset(): void;
}

export function makeMouseState(): MouseState {
  return {
    position: { x: 0, y: 0 },
    left: { down: false, pressed: false },
    reset() { this.left.pressed = false; },
  };
}

export interface KeyboardState {
  keys: Array<{ down: boolean; pressed: boolean }>;
  down(code: number): boolean;
  reset(): void;
}

export function makeKeyboardState(): KeyboardState {
  const keys = Array.from({ length: 256 }, () => ({ down: false, pressed: false }));
  return {
    keys,
    down(code) { return code >= 0 && code < 256 && keys[code].down; },
    reset() { keys.forEach(k => { k.pressed = false; }); },
  };
}
