import { defineConfig } from 'tsup';

// ESM and CJS for bundlers and Node, plus an IIFE (global BetaGamerCheckers) for plain <script> tags.
export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs', 'iife'],
  globalName: 'BetaGamerCheckers',
  dts: true,
  target: 'es2019',
  sourcemap: true,
  clean: true,
  treeshake: true,
});
