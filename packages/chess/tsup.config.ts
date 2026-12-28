import { defineConfig } from 'tsup';

// ESM and CJS for bundlers and Node. No IIFE bundle: chess.js is a peer dependency and stays external.
export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  target: 'es2019',
  sourcemap: true,
  clean: true,
  treeshake: true,
  external: ['chess.js'],
});
