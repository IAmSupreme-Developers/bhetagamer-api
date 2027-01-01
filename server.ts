import { createServer, type Server as HttpServer } from 'http';
import { parse } from 'url';
import next from 'next';
import type { Server as SocketIOServer } from 'socket.io';
import { getSocketIO } from '@/lib/socket/server';
import { rehydrateGameState } from '@/lib/game-engine-multi/GameStateManager';
import { assertOwnerConfig } from '@/lib/gaas/owner';
import { drainPendingWrites, disconnectRedis } from '@/lib/redis/client';
import { initializeChessGameHandlers } from '@/lib/games/chess/socket-handlers';
import { initializeTicTacToeHandlers } from '@/lib/games/tictactoe/socket-handlers';
import { initializeCheckersHandlers } from '@/lib/games/checkers/socket-handlers';
import { initializeConnect4Handlers } from '@/lib/games/connect4/socket-handlers';
import { initializePoolHandlers } from '@/lib/games/pool/socket-handlers';
import { initializeHexGLHandlers } from '@/lib/games/hexgl/socket-handlers';
import { initializeChkobeHandlers } from '@/lib/games/chkobe/socket-handlers';
import { guardSockets } from '@/lib/socket/guard';
import { initializeArcheryHandlers } from '@/lib/games/archery/socket-handlers';
import { initializeLudoHandlers } from '@/lib/games/ludo/socket-handlers';
import { initializeFightArenaHandlers } from '@/lib/games/fight-arena/socket-handlers';
import { initializeFootballHandlers } from '@/lib/games/football/socket-handlers';

const dev = process.env.NODE_ENV !== 'production';
const hostname = '0.0.0.0';
const port = parseInt(process.env.PORT || '2500', 10);

const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();

// ── Shutdown state, module-scoped ─────────────────────────────────────────
//
// Deliberately NOT declared inside app.prepare().then() — the crash
// safety net below (PENDING.md #7b) has to cover the ENTIRE process
// lifetime, including a crash during rehydrateGameState() or Next's own
// prepare(), both of which run BEFORE the .then() callback. io/httpServer
// don't exist yet during that window, so both are nullable here and every
// access below is guarded — a crash before the server ever started
// listening still gets a controlled, logged exit instead of Node's raw
// default, it just has nothing to io.close()/httpServer.close() yet.
let io: SocketIOServer | null = null;
let httpServer: HttpServer | null = null;
let shuttingDown = false;

/**
 * Reused by SIGTERM/SIGINT (below) AND by the uncaughtException/
 * unhandledRejection handlers (also below) — a crash-triggered shutdown
 * drains Redis writes exactly like a deploy-triggered one does. The only
 * difference is exitCode (1 for a crash, 0 for a clean signal) and a
 * hard ceiling on the whole sequence: a crash means something is already
 * in an unknown state, so this must not be allowed to hang forever
 * waiting on a drain that a corrupted process might never finish.
 */
async function shutdown(reason: string, exitCode = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[shutdown] triggered by ${reason}, draining before exit (code ${exitCode})...`);

  const timeout = new Promise<void>((resolve) => {
    setTimeout(() => {
      console.warn('[shutdown] hard timeout hit — forcing exit without a clean drain');
      resolve();
    }, 15_000); // generous over drainPendingWrites' own 8s default, bounded regardless
  });

  const doShutdown = (async () => {
    // Stop accepting new work first, so nothing new gets queued into
    // pendingWrites while we're draining what's already there. Guarded —
    // these may not exist yet if the crash happened during startup.
    io?.close();
    httpServer?.close();
    await drainPendingWrites();
    await disconnectRedis();
  })();

  await Promise.race([doShutdown, timeout]);

  console.log('[shutdown] done');
  process.exit(exitCode);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

// ── PENDING.md #7b: global crash safety net ───────────────────────────────
//
// Node's default behavior with neither of these handled: log a stack
// trace and exit, uncontrolled — no drain, no cleanup, silent-in-dev
// (Next's dev tooling cushions it), fatal-in-prod. Never try to "recover"
// and keep running after an uncaughtException — the process may be in a
// genuinely inconsistent state; log it, shut down through the same drain
// path as a real deploy, exit non-zero, let the process manager
// (PM2/systemd/Docker) restart clean.
//
// This was already a real gap for turn-based games (one bad event
// handler could take the whole server down). It became a much sharper
// one designing the real-time track (docs/5/03, docs/5/05): a tick loop
// makes an unhandled exception RECURRING, not one-off — it fires again
// next tick, at 20Hz, until something stops it. This is why #7b was
// escalated to a stated prerequisite before that tick loop
// (src/lib/games/shared/realtime/tick-loop.ts) ever runs for real.
//
// Registered here, at module scope, not inside app.prepare().then() —
// see the comment on the module-scoped state above for why that matters.
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err);
  void shutdown('uncaughtException', 1);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('[unhandledRejection]', reason, 'at', promise);
  void shutdown('unhandledRejection', 1);
});

app.prepare().then(async () => {
  // Refuse to boot with a missing/short API key or half-set webhook config.
  if (process.env.CONFIG_API_KEY_VERIFICATION !== 'false') assertOwnerConfig();

  // Restore rooms/queues/pending-disconnect-timers from Redis BEFORE the
  // server starts accepting connections, so no client can create or join
  // a room while rehydration is still in flight (which would race the
  // in-memory Maps rehydrate() is populating).
  await rehydrateGameState();

  const server = createServer(async (req, res) => {
    try {
      const parsedUrl = parse(req.url!, true);
      await handle(req, res, parsedUrl);
    } catch (err) {
      console.error('Error occurred handling', req.url, err);
      res.statusCode = 500;
      res.end('internal server error'); 
    }
  });
  httpServer = server;

  // Initialize Socket.IO
  const socketServer = getSocketIO(server);
  io = socketServer;
  // Before ANY game registers its namespace: one handler that throws must not be able to take the whole server down (see the file).
  guardSockets(socketServer);

  // Initialize game handlers
  initializeChessGameHandlers(socketServer);
  initializeTicTacToeHandlers(socketServer);
  initializeCheckersHandlers(socketServer);
  initializeConnect4Handlers(socketServer);
  initializePoolHandlers(socketServer);
  initializeHexGLHandlers(socketServer);

  initializeChkobeHandlers(socketServer);
  initializeArcheryHandlers(socketServer);
  initializeLudoHandlers(socketServer);
  initializeFightArenaHandlers(socketServer);
  initializeFootballHandlers(socketServer);

  server
    .once('error', (err) => {
      console.error(err);
      process.exit(1);
    })
    .listen(port, () => {
      console.log(`> Ready on http://${hostname}:${port}`);
      console.log(`> Socket.IO ready on path: /api/socket/io`);
    });
});