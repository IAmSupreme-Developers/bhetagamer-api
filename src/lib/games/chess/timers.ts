import type { Namespace } from 'socket.io';
import { gameStateManager } from '@/lib/game-engine-multi/GameStateManager';
import { DEFAULT_CONFIG } from '@beta-gamer/chess';
import { markSessionEnded } from './session';
import type { ChessGameData } from './types';

const clockTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
const afkTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
const afkWarnings: Map<string, ReturnType<typeof setTimeout>> = new Map();
export const afkState: Map<string, { playerId: string; expiresAt: number }> = new Map();

/**
 * The AFK timeout of a match that allows automatic moves (config.maxAutoMoves > 0) calls this to play one for the player whose turn it is.
 * Set once by the socket handlers (the move logic needs the namespace and the game-over reporter, and they import this file).
 * Returns false when the move could not be played, in which case the player forfeits as they do when no automatic moves are allowed.
 */
type AutoMoveHandler = (roomId: string, playerId: string) => boolean;
let autoMoveHandler: AutoMoveHandler | null = null;
export function setAutoMoveHandler(fn: AutoMoveHandler): void { autoMoveHandler = fn; }

export function startMoveTimer(roomId: string, namespace: Namespace): void {
  clearMoveTimer(roomId);

  const room = gameStateManager.getRoom(roomId);
  if (!room) return;

  const gameData = room.gameData as ChessGameData;
  const config = gameData.config ?? DEFAULT_CONFIG;
  const currentPlayer = room.players[room.currentTurn];
  const remaining = gameData.playerTimers[currentPlayer.id] ?? config.initialMs;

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

  // AFK warning (config.afkWarnMs after the turn started; 60 s unless the match says otherwise)
  afkWarnings.set(roomId, setTimeout(() => {
    const r = gameStateManager.getRoom(roomId);
    if (!r || r.state !== 'playing') return;
    const pid = r.players[r.currentTurn].id;
    const left = Math.max(0, config.afkTimeoutMs - config.afkWarnMs);
    const expiresAt = Date.now() + left;
    afkState.set(roomId, { playerId: pid, expiresAt });
    namespace.to(roomId).emit('chess:afk_warning', { playerId: pid, secondsRemaining: Math.round(left / 1000), expiresAt });
  }, config.afkWarnMs));

  // AFK timeout (config.afkTimeoutMs; 90 s unless the match says otherwise): an automatic move while the match allows some, then a forfeit
  afkTimers.set(roomId, setTimeout(() => {
    const r = gameStateManager.getRoom(roomId);
    if (!r || r.state !== 'playing') return;
    const gd = r.gameData as ChessGameData;
    const pid = r.players[r.currentTurn].id;
    if (config.maxAutoMoves > 0 && (gd.autoMoves?.[pid] ?? 0) < config.maxAutoMoves && autoMoveHandler) {
      // the move path restarts the timers itself; nothing else to do here
      if (autoMoveHandler(roomId, pid)) return;
    }
    const winner = r.players[r.currentTurn === 0 ? 1 : 0];
    clearMoveTimer(roomId);
    gameStateManager.endGame(roomId, winner.id);
    console.log(`[chess] game:over  roomId=${roomId} winner=${winner.id} reason=afk_timeout`);
    namespace.to(roomId).emit('game:over', { winner: winner.id, reason: 'afk_timeout', pgn: gd.pgn, fen: gd.fen });
    markSessionEnded(roomId, winner.id, 'afk_timeout', gd.pgn);
  }, config.afkTimeoutMs));
}

export function clearMoveTimer(roomId: string): void {
  const c = clockTimers.get(roomId); if (c) { clearTimeout(c); clockTimers.delete(roomId); }
  const a = afkTimers.get(roomId); if (a) { clearTimeout(a); afkTimers.delete(roomId); }
  const w = afkWarnings.get(roomId); if (w) { clearTimeout(w); afkWarnings.delete(roomId); }
  afkState.delete(roomId);
}
