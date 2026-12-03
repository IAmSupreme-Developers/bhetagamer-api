import type { Config } from 'tailwindcss';

// Loaded via `@config` in globals.css. Tailwind v4 is CSS-first, but Tremor
// ships components whose class names only exist inside its own compiled JS —
// this content glob is what lets the JIT scanner find and generate them.
const config: Config = {
  content: [
    './src/**/*.{ts,tsx}',
    './node_modules/@tremor/**/*.{js,ts,jsx,tsx}',
  ],
};

export default config;
