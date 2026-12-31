/**
 * RoomStore — the contract every storage backend must satisfy.
 *
 * Why this exists (PENDING.md #5):
 * All game rooms currently live in one process's RAM as a globalThis Map.
 * A deploy, crash, or even a second server instance wipes every live match.
 * This interface is Phase 1 of fixing that: it decouples every game handler
 * from *how* rooms are stored, so we can swap the backend (Redis, external
 * service, per-game process) without touching a single game file.
 *
 * Right now the only implementation is MultiGameStateManager, which is
 * still fully in-memory for reads (same as before this contract existed)
 * but now ALSO write-through persists every mutation to Redis and restores
 * from it on boot (PENDING.md #5 Phase 2 — see GameStateManager.ts). A
 * true async, Redis-native implementation was evaluated for Phase 2 and
 * rejected: every method on this interface is synchronous, and real Redis
 * calls are network I/O, so that would require every method here to
 * return a Promise and every one of ~190 call sites across the game
 * handlers to add `await`. The write-through approach gets restart-
 * survival without that rewrite; it does not by itself support running
 * multiple concurrent server instances (that's a real Phase 3 concern —
 * see rehydrate()'s docstring for the specific things that don't survive
 * multi-instance: the in-process AFK timer closures in particular).
 *
 * Rules for all implementations:
 *  - All room state must be serializable plain objects (no class instances,
 *    no Buffers, no Sockets). This is what makes Redis possible later.
 *  - Game engines (Chess, TicTacToeEngine, etc.) live in the handler that
 *    created them, recreated from the serialized board state if needed.
 *    They must never be stored inside gameData.
 */

import type {
  GameRoom,
  Player,
  MatchmakingQueue,
  BaseGameData,
} from './GameStateManager';

export interface RoomStore {

  // ── Room lifecycle ──────────────────────────────────────────────────────

  createRoom(
    gameType: string,
    playerCountOrFirstPlayer: number | Player,
    firstPlayer?: Player,
  ): GameRoom;

  createPrivateRoom(
    gameType: string,
    playerCountOrFirstPlayer: number | Player,
    firstPlayerOrRoomCode: Player | string,
    roomCode?: string,
    tenantId?: string,
    mode?: 'live' | 'test' | 'training',
    matchType?: string,
  ): GameRoom;

  getRoom(roomId: string): GameRoom | undefined;
  getRoomByPlayerId(playerId: string): GameRoom | undefined;
  getRoomBySocketId(socketId: string): GameRoom | undefined;
  getRoomByCode(roomCode: string, tenantId?: string): GameRoom | undefined;
  getRoomBySessionId(sessionId: string): GameRoom | undefined;
  getActiveRooms(gameType?: string): GameRoom[];

  addPlayerToRoom(roomId: string, player: Player): boolean;
  addSpectator(roomId: string, spectator: Player): boolean;
  removeSpectatorBySocketId(socketId: string): GameRoom | undefined;

  /**
   * Merge partial game data into the room (cheap incremental update).
   * Use for e.g. updating just the board after a move.
   * gameData must be a plain serializable object — no class instances.
   */
  updateGameState(
    roomId: string,
    gameData: Record<string, unknown>,
    moveData?: unknown,
  ): void;

  /**
   * Replace gameData entirely with a fully-typed object.
   * Use when you have the complete state after a move.
   * gameData must be a plain serializable object — no class instances.
   */
  setGameData(roomId: string, gameData: BaseGameData): void;

  setGroups(roomId: string, groups: string[][]): void;
  groupsRemaining(roomId: string, excludingPlayerId?: string): number;
  getGroups(roomId: string): string[][] | null;
  getGroupIndex(roomId: string, playerId: string): number;

  switchTurn(roomId: string): void;
  setTurn(roomId: string, playerIndex: number): void;

  endGame(roomId: string, winner?: string): void;
  deleteRoom(roomId: string): void;

  // ── Reconnection ────────────────────────────────────────────────────────

  handleDisconnect(socketId: string, reconnectWindow?: number): void;
  handleReconnect(playerId: string, newSocketId: string): boolean;
  handlePlayerQuit(playerId: string): void;

  // ── Matchmaking ─────────────────────────────────────────────────────────

  addToMatchmaking(queue: MatchmakingQueue): void;
  removeFromMatchmaking(playerId: string, gameType: string): void;
  removeFromMatchmakingBySocketId(socketId: string): void;
  getQueueEntryBySocketId(socketId: string): MatchmakingQueue | null;
  getQueuePosition(playerId: string, gameType: string): number;
  findMatch(gameType: string, playerId: string): MatchmakingQueue | null;
}
