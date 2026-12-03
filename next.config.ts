import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  /**
   * 🎯 Real flag, not boilerplate — this app runs via a custom
   * server.ts (Socket.IO attached to a plain http.Server), started
   * with `tsx server.ts`, not `next start`. `next build` is used only
   * to compile the API routes; the actual runtime is server.ts. This
   * means standard Vercel serverless deployment does NOT work for
   * this app — Vercel's serverless functions don't support the
   * persistent WebSocket connections Socket.IO needs. This needs a
   * host that runs a long-lived Node process: Render, Railway, Fly.io,
   * or a plain VPS. Worth deciding before assuming "same as the other
   * three projects."
   */
};

export default nextConfig;
