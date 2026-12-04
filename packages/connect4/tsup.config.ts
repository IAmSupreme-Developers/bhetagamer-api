import { defineConfig } from 'tsup';

// ESM and CJS for bundlers and Node, plus an IIFE (global BetaGamerConnect4) for plain <script> tags.
export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs', 'iife'],
  globalName: 'BetaGamerConnect4',
  dts: true,
  target: 'es2019',
  sourcemap: true,
  clean: true,
  treeshake: true,
});
