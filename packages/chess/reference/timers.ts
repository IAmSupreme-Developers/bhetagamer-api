import type { Namespace } from 'socket.io';
import { gameStateManager } from '@/lib/game-engine-multi/GameStateManager';
import { markSessionEnded } from './session';
import type { ChessGameData } from './types';

const clockTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
const afkTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
const afkWarnings: Map<string, ReturnType<typeof setTimeout>> = new Map();
export const afkState: Map<string, { playerId: string; expiresAt: number }> = new Map();

const AFK_WARNING_MS = 60_000;
const AFK_TIMEOUT_MS = 90_000;

export function startMoveTimer(roomId: string, namespace: Namespace): void {
  clearMoveTimer(roomId);

  const room = gameStateManager.getRoom(roomId);
  if (!room) return;

  const gameData = room.gameData as ChessGameData;
  const currentPlayer = room.players[room.currentTurn];
  const remaining = gameData.playerTimers[currentPlayer.id] ?? 600_000;

  // Clock timeout — fires when player's remaining time hits zero
  clockTimers.set(roomId, setTimeout(() => {
    const r = gameStateManager.getRoom(roomId);
    if (!r || r.state !== 'playing') return;
    const winner = r.players[r.currentTurn === 0 ? 1 : 0];
    clearMoveTimer(roomId);
    gameStateManager.endGame(roomId, winner.id);
    const gd = r.gameData as ChessGameData;
    console.log(`[chess] game:over  roomId=${roomId} winner=${winner.id} reason=timeout (clock)`);
    namespace.to(roomId).emit('game:over', { winner: winner.id, reason: 'timeout', pgn: gd.pgn, fen: gd.fen });
    markSessionEnded(roomId, winner.id, 'timeout', gd.pgn);
  }, remaining));

  if (!gameData.afkTimeoutEnabled) return;

  // AFK warning at 60s
  afkWarnings.set(roomId, setTimeout(() => {
    const r = gameStateManager.getRoom(roomId);
    if (!r || r.state !== 'playing') return;
    const pid = r.players[r.currentTurn].id;
    const expiresAt = Date.now() + 30_000;
    afkState.set(roomId, { playerId: pid, expiresAt });
    namespace.to(roomId).emit('chess:afk_warning', { playerId: pid, secondsRemaining: 30, expiresAt });
  }, AFK_WARNING_MS));

  // AFK timeout at 90s
  afkTimers.set(roomId, setTimeout(() => {
    const r = gameStateManager.getRoom(roomId);
    if (!r || r.state !== 'playing') return;
    const winner = r.players[r.currentTurn === 0 ? 1 : 0];
    clearMoveTimer(roomId);
    gameStateManager.endGame(roomId, winner.id);
    const gd = r.gameData as ChessGameData;
    console.log(`[chess] game:over  roomId=${roomId} winner=${winner.id} reason=afk_timeout`);
    namespace.to(roomId).emit('game:over', { winner: winner.id, reason: 'afk_timeout', pgn: gd.pgn, fen: gd.fen });
    markSessionEnded(roomId, winner.id, 'afk_timeout', gd.pgn);
  }, AFK_TIMEOUT_MS));
}

export function clearMoveTimer(roomId: string): void {
  const c = clockTimers.get(roomId); if (c) { clearTimeout(c); clockTimers.delete(roomId); }
  const a = afkTimers.get(roomId); if (a) { clearTimeout(a); afkTimers.delete(roomId); }
  const w = afkWarnings.get(roomId); if (w) { clearTimeout(w); afkWarnings.delete(roomId); }
  afkState.delete(roomId);
}
