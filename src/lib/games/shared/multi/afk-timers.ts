import type { Namespace } from 'socket.io';
import { gameStateManager } from '../../../game-engine-multi/GameStateManager';

export interface AfkConfig {
  timeoutMs: number;
  warnMs: number;
}

interface AfkEntry {
  warn: ReturnType<typeof setTimeout>;
  forfeit: ReturnType<typeof setTimeout>;
}

const timers = new Map<string, AfkEntry>();
export const afkState = new Map<string, { playerId: string; expiresAt: number }>();

const timerGen = new Map<string, number>(); // roomId → current generation

export function clearAfkTimer(roomId: string): void {
  const t = timers.get(roomId);
  if (t) { clearTimeout(t.warn); clearTimeout(t.forfeit); timers.delete(roomId); console.log(`[AFK] RESET room=${roomId}`); }
  afkState.delete(roomId);
  timerGen.delete(roomId);
}

export function startAfkTimer(
  roomId: string,
  namespace: Namespace,
  warningEvent: string,
  onForfeit: (roomId: string, loserId: string) => void,
  cfg: AfkConfig,
): void {
  clearAfkTimer(roomId);
  const room = gameStateManager.getRoom(roomId);
  if (!room) return;

  const gen = (timerGen.get(roomId) ?? 0) + 1;
  timerGen.set(roomId, gen);

  const activePlayer = room.players[room.currentTurn];
  const startedAt = Date.now();
  console.log(`[AFK] room=${roomId} player=${activePlayer.id} gen=${gen} timeout=${cfg.timeoutMs / 1000}s started at ${new Date(startedAt).toISOString()}`);

  const warn = setTimeout(() => {
    if (timerGen.get(roomId) !== gen) return; // stale
    const r = gameStateManager.getRoom(roomId);
    if (!r || r.state !== 'playing') return;
    const expiresAt = Date.now() + (cfg.timeoutMs - cfg.warnMs);
    const remaining = Math.round((cfg.timeoutMs - cfg.warnMs) / 1000);
    afkState.set(roomId, { playerId: activePlayer.id, expiresAt });
    console.log(`[AFK] WARNING room=${roomId} player=${activePlayer.id} gen=${gen} ${remaining}s remaining`);
    // expiresAt alongside secondsRemaining: the client should count down off this absolute deadline, not the relative
    // number — secondsRemaining only reflects what the server measured before this event was sent/received, so any
    // delay in delivery makes a purely relative countdown fire early or late relative to the server's real forfeit time.
    namespace.to(roomId).emit(warningEvent, { playerId: activePlayer.id, secondsRemaining: remaining, expiresAt });
  }, cfg.warnMs);

  const forfeit = setTimeout(() => {
    if (timerGen.get(roomId) !== gen) return; // stale
    const r = gameStateManager.getRoom(roomId);
    if (!r || r.state !== 'playing') return;
    const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(`[AFK] FORFEIT room=${roomId} player=${activePlayer.id} gen=${gen} after ${elapsed}s`);
    clearAfkTimer(roomId);
    onForfeit(roomId, activePlayer.id);
  }, cfg.timeoutMs);

  timers.set(roomId, { warn, forfeit });
}
