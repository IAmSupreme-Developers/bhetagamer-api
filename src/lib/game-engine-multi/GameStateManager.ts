/**
 * Multi-player game state manager.
 * Supports 2–N players per room. Turn rotates (currentTurn + 1) % playerCount.
 */

import { v4 as uuidv4 } from 'uuid';
import type { RoomStore } from './RoomStore';
import { getRedis, connectRedis, trackWrite } from '../redis/client';
import {
  roomKey, roomsIndexKey,
  mmQueueKey, mmQueuesIndexKey,
  discKey, discIndexKey,
} from './persistence-keys';

// ── Types ──────────────────────────────────────────────────────────────────

export interface Player {
  id: string;
  socketId: string;
  username: string;
  elo?: number;
  isBot?: boolean;
  difficulty?: 'easy' | 'medium' | 'hard';
  botId?: string;
  color?: string;
  groupId?: string;
}

/**
 * Base contract for all game data objects.
 * Index signature allows any extra game-specific fields without casting.
 * Shared infrastructure (socket-base, bot-move, lifecycle) reads
 * sessionId and afkTimeoutEnabled without needing a cast.
 */
export interface BaseGameData {
  sessionId?: string;
  afkTimeoutEnabled?: boolean;
  [key: string]: unknown;
}

export interface GameRoom {
  id: string;
  gameType: string;
  playerCount: number;
  players: Player[];
  spectators: Player[];
  state: 'waiting' | 'playing' | 'paused' | 'finished';
  currentTurn: number;
  gameData: BaseGameData;
  createdAt: number;
  lastMoveAt: number;
  winner?: string;
  moveHistory: any[];
  roomCode?: string;
  tenantId?: string;
  mode?: 'live' | 'test' | 'training';
  matchType?: string;
  /**
   * Nested group structure: Array<Array<playerId>>
   * Outer = teams/sides. Inner = teammates on the same side.
   * e.g. 1v1: [['p1'], ['p2']]
   *      2v2: [['p1','p2'], ['p3','p4']]
   *      4p Ludo: [['p1'], ['p2'], ['p3'], ['p4']]
   */
  groups?: string[][];
}

export interface MatchmakingQueue {
  playerId:       string;
  socketId:       string;
  username:       string;
  elo:            number;
  gameType:       string;
  timestamp:      number;
  tenantId?:      string;
  sessionMode?:   'live' | 'test' | 'training';
  sessionId?:     string;
}

// ── Serialization guard ────────────────────────────────────────────────────

/**
 * Throws in development if gameData contains anything that can't survive
 * JSON round-trip (class instances, Buffers, functions, circular refs).
 * Runs only in dev — zero cost in production.
 * This is what enforces the "no class instances in gameData" rule that
 * Phase 2 (Redis) depends on.
 */
function assertSerializable(data: unknown, caller: string): void {
  try {
    JSON.stringify(data);
  } catch (e) {
    throw new Error(
      `[GameStateManager.${caller}] gameData is not serializable. ` +
      `Class instances (Chess, TicTacToeEngine, etc.) must not be stored in gameData — ` +
      `they break Redis (Phase 2) and cross-process state (Phase 3). ` +
      `Store plain board/FEN/clocks instead and recreate the engine from that in your handler. ` +
      `Original error: ${e}`
    );
  }
}

// ── Rehydration revive registry ──────────────────────────────────────────
//
// A room's gameData can hold a live class instance (e.g. ArcheryEngine)
// as long as the process never restarts — persistRoom() only ever sends a
// JSON *copy* to Redis, it never touches the in-memory object, so within
// one continuous process nothing here matters at all.
//
// It only matters for a room that gets reconstructed by rehydrate() after
// a real restart: JSON.parse there gives back a PLAIN object with all the
// same data but none of the original prototype/methods. Games whose move
// logic already reconstructs a fresh engine from plain state on every
// mutation (Connect4, Checkers) were never actually affected by this —
// but archery/chkobe/ludo call methods directly on the stored instance,
// so the first real move in a rehydrated room throws.
//
// Rather than patch every one of those call sites per game (easy to miss
// one), each affected game registers a small function here that knows how
// to rebuild its own engine from whatever plain data survived the JSON
// round-trip. rehydrate() calls it once per restored room, before the
// room is ever stored back into the live Map — so every downstream call
// site is fixed at the source, automatically.
type ReviveFn = (gameData: any, room: GameRoom) => void;
const reviveRegistry = new Map<string, ReviveFn>();

/**
 * Register a gameData reviver for a gameType. Call this once at module
 * load in that game's socket-handlers.ts (see archery/chkobe/ludo for
 * the pattern — connect4 didn't need this, its one affected call site
 * was fixed locally instead, see COMPLETED.md) — order relative to
 * server startup doesn't matter as long as it's registered before
 * rehydrate() runs, which server.ts already guarantees by importing all
 * game handler modules before calling rehydrateGameState().
 */
export function registerGameDataRevive(gameType: string, fn: ReviveFn): void {
  reviveRegistry.set(gameType, fn);
}

// ── Pacing-model registry ─────────────────────────────────
//
// Two places in this file behave differently for a real-time game vs a
// turn-based one, and both need to know which kind a given gameType is:
//
//  1. handleDisconnect() below — turn-based games pause the whole room
//     when a player disconnects (correct: nothing can proceed without the
//     active player anyway). Real-time games must NOT do this by default
//     — other players shouldn't be frozen because one person's socket
//     dropped; the tick loop keeps running for everyone else while the
//     disconnected player sits in their reconnect grace period.
//  2. rehydrate() — a real-time room found in 'playing' state after a
//     restart has no tick loop and no persisted tick-level state to
//     resume into (see docs/5/04-persistence-and-redis.md). Restoring it
//     as live would leave a permanently broken, un-endable room. It has
//     to be ended instead.
//
// Same registration pattern as registerGameDataRevive above, for the same
// reason — a game registers itself once at module load, instead of this
// file maintaining a hardcoded list of game type names that's easy to
// forget to update.
const realtimeGameTypes = new Set<string>();

export type DisconnectAction = 'pause' | 'continue';
export type DisconnectPolicy = (room: GameRoom) => DisconnectAction;

// Keyed by gameType. Default (nothing registered) is 'pause' — today's
// existing turn-based behavior, completely unchanged for every game
// that doesn't call registerRealtimeGameType. A realtime game's
// disconnect NUANCE (an 8-player battle royale tolerating stragglers vs
// a 1v1 duel ending immediately) is defined entirely in that game's own
// file, from now on — GameStateManager.ts exposes the registration
// point once and never needs another edit for a new game's disconnect
// behavior.
const disconnectPolicies = new Map<string, DisconnectPolicy>();

export interface RealtimeGameOptions {
  /** Defaults to always 'continue' — other players keep playing while
   *  one reconnects. Override for a specific game's own nuance. */
  disconnectPolicy?: DisconnectPolicy;
  /**
   * Called whenever a room belonging to this gameType is actually
   * deleted (deleteRoom, below — the single common cleanup point every
   * path eventually routes through). This closes a real, previously-
   * unnoticed gap: a real-time room's GameRoomRuntime — the object
   * actually holding the running tick loop — lives entirely in that
   * game's own private `runtimes` Map inside its own socket-handlers.ts,
   * which GameStateManager has no visibility into at all. When a match
   * ends NORMALLY (checkGameOver returns a result), GameRoomRuntime.end()
   * already correctly stops its own tick loop before this file ever gets
   * involved. But when ALL players disconnect and never return, the
   * cleanup happens entirely on THIS side (handlePlayerQuit →
   * deleteRoom) with no way to reach back into the other file's runtime
   * — so the tick loop just keeps running forever, completely orphaned,
   * consuming CPU at 20Hz with no room, no players, nothing, until a
   * full server restart. Found live: repeated "[tick-loop] dropped ~5
   * tick(s) — server overloaded" warnings on a running VPS, traced back
   * to exactly this. Register a callback here that looks up and ends
   * your own runtime for the given roomId, and this can never happen
   * again for your game.
   */
  onRoomRemoved?: (roomId: string) => void;
}

const roomRemovedHooks = new Map<string, (roomId: string) => void>();

/**
 * Call once at module load in a real-time game's socket-handlers.ts.
 * Registers both things GameStateManager needs to know about a
 * real-time gameType: that rehydrate() shouldn't try to restore a
 * mid-match room after a restart (no tick loop, nothing to resume into
 * — see docs/5/04), and how disconnect should behave (default:
 * everyone else keeps playing, only override if a specific game needs
 * different nuance).
 */
export function registerRealtimeGameType(gameType: string, opts: RealtimeGameOptions = {}): void {
  realtimeGameTypes.add(gameType);
  disconnectPolicies.set(gameType, opts.disconnectPolicy ?? (() => 'continue'));
  if (opts.onRoomRemoved) roomRemovedHooks.set(gameType, opts.onRoomRemoved);
}

function isRealtimeGame(gameType: string): boolean {
  return realtimeGameTypes.has(gameType);
}

/**
 * Optional per-game notification for the one way a game can end that no game
 * handler is around to see: a disconnected player's reconnect window runs
 * out (see MultiGameStateManager.onReconnectWindowExpired). The result is
 * already reported to the tenant by GameStateManager itself — this exists
 * only so a game can tell its OWN clients (this class has no socket server),
 * e.g. emit `game:over` to the room. Register once at handler-init time.
 */
const disconnectForfeitHooks = new Map<string, (roomId: string, winner: string | undefined) => void>();
export function registerDisconnectForfeitHook(
  gameType: string,
  hook: (roomId: string, winner: string | undefined) => void,
): void {
  disconnectForfeitHooks.set(gameType, hook);
}

function shouldPauseOnDisconnect(room: GameRoom): boolean {
  const policy = disconnectPolicies.get(room.gameType);
  return policy ? policy(room) === 'pause' : true; // unregistered = today's existing turn-based behavior
}

// ── Write-through persistence ────────────────────────────────────────────
//
// REDIS_URL unset (e.g. local dev) → persistence is a silent no-op. Reads
// always come from the in-memory Maps regardless, so nothing breaks; you
// just don't get restart-survival without a Redis URL configured.
const REDIS_ENABLED = !!process.env.REDIS_URL;
if (!REDIS_ENABLED) {
  console.warn('[GameStateManager] REDIS_URL not set — rooms will NOT survive a restart.');
}

// ── Manager ────────────────────────────────────────────────────────────────

/**
 * Room store: in-memory Maps for every read, Redis write-through for
 * restart-survival (PENDING.md #5 Phase 2 — see the "Write-through
 * persistence helpers" section below and rehydrate() at the bottom of
 * this class for the full picture, including what's deliberately NOT
 * restored). All game files import `gameStateManager` (the singleton
 * below) — nothing imports this class directly.
 *
 * ⚠️  gameData must always be plain serializable objects (no class instances,
 *     no Buffers, no Sockets). Game engines live in the handler that uses them
 *     and are recreated from the serialized board state — never stored here.
 *     This was originally required to keep a true async Redis swap possible;
 *     it still matters now because gameData is JSON.stringify'd verbatim on
 *     every persistRoom() call, and stays relevant for Phase 3 (per-game
 *     processes), which this write-through cache does not attempt to solve.
 */
class MultiGameStateManager implements RoomStore {
  private rooms               = new Map<string, GameRoom>();
  private playerRooms         = new Map<string, string>();
  private socketToPlayer      = new Map<string, string>();
  private disconnectedPlayers = new Map<string, { roomId: string; timeout: ReturnType<typeof setTimeout> }>();
  private privateRooms        = new Map<string, string>();
  private sessionRooms        = new Map<string, string>();
  /** socketId → roomId, for spectators only. Deliberately NOT socketToPlayer/playerRooms: a seated player's socket must never resolve as a spectator, or the reverse. */
  private spectatorSockets    = new Map<string, string>();

  /**
   * 🚧 DEAD CODE, confirmed — flagged rather than removed, per explicit
   * decision. This queue and every method touching it (findMatch,
   * addToMatchmakingQueue, removeFromMatchmakingQueue, etc.) has ZERO
   * external callers anywhere in the project — verified directly, not
   * assumed. Every one of the 8 games actually does matchmaking through
   * GroupMatchmaker/GroupMatchmakerV2 instead. This looks like it
   * predates that system and was never cleaned up afterward.
   * Left in place deliberately so it isn't lost if it turns out to be
   * needed or reusable later — but if you're reading this wondering
   * whether it's safe to delete: yes, as of this writing, it is.
   */
  private matchmakingQueue    = new Map<string, MatchmakingQueue[]>();

  // ── Write-through persistence helpers ──────────────────────────────────
  // Called after every mutation of the maps above. Each is fire-and-forget
  // (tracked via trackWrite for shutdown draining) — the in-memory Map was
  // already updated by the caller before this runs, so a slow or failed
  // write never blocks or breaks the current request. It only risks that
  // *specific* change being absent on the next rehydrate.

  private persistRoom(room: GameRoom): void {
    if (!REDIS_ENABLED) return;
    const redis = getRedis();
    trackWrite(connectRedis().then(() => redis.set(roomKey(room.id), JSON.stringify(room))));
    trackWrite(connectRedis().then(() => redis.sAdd(roomsIndexKey(), room.id)));
  }

  private persistDeleteRoom(roomId: string): void {
    if (!REDIS_ENABLED) return;
    const redis = getRedis();
    trackWrite(connectRedis().then(() => redis.del(roomKey(roomId))));
    trackWrite(connectRedis().then(() => redis.sRem(roomsIndexKey(), roomId)));
  }

  private persistQueue(gameType: string): void {
    if (!REDIS_ENABLED) return;
    const redis = getRedis();
    const q = this.matchmakingQueue.get(gameType) ?? [];
    if (q.length === 0) {
      trackWrite(connectRedis().then(() => redis.del(mmQueueKey(gameType))));
      trackWrite(connectRedis().then(() => redis.sRem(mmQueuesIndexKey(), gameType)));
    } else {
      trackWrite(connectRedis().then(() => redis.set(mmQueueKey(gameType), JSON.stringify(q))));
      trackWrite(connectRedis().then(() => redis.sAdd(mmQueuesIndexKey(), gameType)));
    }
  }

  /**
   * Persist a pending "forfeit if they don't reconnect in time" window so
   * a deploy doesn't silently erase it (see rehydrate() below).
   */
  private persistDisconnect(playerId: string, roomId: string, disconnectedAt: number, reconnectWindow: number): void {
    if (!REDIS_ENABLED) return;
    const redis = getRedis();
    const payload = JSON.stringify({ roomId, disconnectedAt, reconnectWindow });
    trackWrite(connectRedis().then(() => redis.set(discKey(playerId), payload)));
    trackWrite(connectRedis().then(() => redis.sAdd(discIndexKey(), playerId)));
  }

  private clearPersistedDisconnect(playerId: string): void {
    if (!REDIS_ENABLED) return;
    const redis = getRedis();
    trackWrite(connectRedis().then(() => redis.del(discKey(playerId))));
    trackWrite(connectRedis().then(() => redis.sRem(discIndexKey(), playerId)));
  }

  // ── Room lifecycle ─────────────────────────────────────────────────────

  createRoom(gameType: string, playerCountOrFirstPlayer: number | Player, firstPlayer?: Player): GameRoom {
    const playerCount = typeof playerCountOrFirstPlayer === 'number' ? playerCountOrFirstPlayer : 2;
    const fp          = typeof playerCountOrFirstPlayer === 'number' ? firstPlayer! : playerCountOrFirstPlayer;
    const room: GameRoom = {
      id: uuidv4(), gameType, playerCount,
      players: [fp], spectators: [],
      state: 'waiting', currentTurn: 0,
      gameData: {}, createdAt: Date.now(), lastMoveAt: Date.now(), moveHistory: [],
    };
    this.rooms.set(room.id, room);
    this.playerRooms.set(fp.id, room.id);
    this.socketToPlayer.set(fp.socketId, fp.id);
    this.persistRoom(room);
    return room;
  }

  createPrivateRoom(
    gameType: string,
    playerCountOrFirstPlayer: number | Player,
    firstPlayerOrRoomCode: Player | string,
    roomCode?: string,
    tenantId?: string,
    mode?: 'live' | 'test' | 'training',
    matchType?: string,
  ): GameRoom {
    let fp: Player, code: string, playerCount: number;
    if (typeof playerCountOrFirstPlayer === 'number') {
      playerCount = playerCountOrFirstPlayer;
      fp          = firstPlayerOrRoomCode as Player;
      code        = roomCode!;
    } else {
      playerCount = 2;
      fp          = playerCountOrFirstPlayer;
      code        = firstPlayerOrRoomCode as string;
    }
    const room       = this.createRoom(gameType, playerCount, fp);
    room.roomCode    = code.toUpperCase();
    room.tenantId    = tenantId;
    room.mode        = mode;
    room.matchType   = matchType;
    this.privateRooms.set(this.privateRoomKey(code, tenantId), room.id);
    this.persistRoom(room); // re-persist: createRoom() already wrote it once without roomCode/tenantId/mode/matchType
    return room;
  }

  getRoomByCode(roomCode: string, tenantId?: string): GameRoom | undefined {
    const roomId = this.privateRooms.get(this.privateRoomKey(roomCode, tenantId));
    return roomId ? this.rooms.get(roomId) : undefined;
  }

  private privateRoomKey(roomCode: string, tenantId?: string): string {
    return `${tenantId || ''}:${roomCode.toUpperCase()}`;
  }

  getRoom(roomId: string): GameRoom | undefined               { return this.rooms.get(roomId); }
  getRoomByPlayerId(playerId: string): GameRoom | undefined   { const id = this.playerRooms.get(playerId); return id ? this.rooms.get(id) : undefined; }
  getRoomBySocketId(socketId: string): GameRoom | undefined   { const pid = this.socketToPlayer.get(socketId); return pid ? this.getRoomByPlayerId(pid) : undefined; }

  getRoomBySessionId(sessionId: string): GameRoom | undefined {
    const id = this.sessionRooms.get(sessionId);
    console.log(`[GSM:getRoomBySessionId] sessionId=${sessionId} → roomId=${id ?? 'NOT FOUND'}`);
    return id ? this.rooms.get(id) : undefined;
  }

  getActiveRooms(gameType?: string): GameRoom[] {
    const all = [...this.rooms.values()];
    return gameType ? all.filter(r => r.gameType === gameType) : all;
  }

  addPlayerToRoom(roomId: string, player: Player): boolean {
    const room = this.rooms.get(roomId);
    if (!room || room.players.length >= room.playerCount) return false;
    room.players.push(player);
    this.playerRooms.set(player.id, roomId);
    this.socketToPlayer.set(player.socketId, player.id);
    if (room.players.length === room.playerCount) {
      room.state     = 'playing';
      room.lastMoveAt = Date.now();
    }
    this.persistRoom(room);
    return true;
  }

  addSpectator(roomId: string, spectator: Player): boolean {
    const room = this.rooms.get(roomId);
    if (!room) return false;
    // One entry per socket: a repeat game:spectate, or a switch to another room, replaces it.
    this.removeSpectatorBySocketId(spectator.socketId);
    room.spectators.push(spectator);
    this.spectatorSockets.set(spectator.socketId, roomId);
    this.persistRoom(room);
    return true;
  }

  /**
   * Drops the spectator entry this socket holds (if any) and returns the room it was in, so
   * the caller can tell that room's viewers the count changed. Returns undefined when the
   * socket wasn't spectating anything.
   */
  removeSpectatorBySocketId(socketId: string): GameRoom | undefined {
    const roomId = this.spectatorSockets.get(socketId);
    if (!roomId) return undefined;
    this.spectatorSockets.delete(socketId);
    const room = this.rooms.get(roomId);
    if (!room) return undefined;
    room.spectators = room.spectators.filter(s => s.socketId !== socketId);
    this.persistRoom(room);
    return room;
  }

  /**
   * Merge partial game data into the room.
   * Use this for incremental updates (e.g. just updating board after a move).
   * ⚠️  gameData must be plain serializable objects — no class instances.
   *     Storing a class instance here breaks Phase 2 (Redis) silently.
   */
  updateGameState(roomId: string, gameData: Record<string, unknown>, moveData?: any): void {
    if (process.env.NODE_ENV !== 'production') assertSerializable(gameData, 'updateGameState');
    const room = this.rooms.get(roomId);
    if (!room) return;
    room.gameData    = { ...room.gameData, ...gameData };
    room.lastMoveAt  = Date.now();
    if (moveData) room.moveHistory.push({ ...moveData, timestamp: Date.now() });
    if (gameData?.sessionId) {
      this.sessionRooms.set(gameData.sessionId as string, roomId);
      console.log(`[GSM:updateGameState] mapping sessionId=${gameData.sessionId} → roomId=${roomId}`);
    }
    this.persistRoom(room);
  }

  /**
   * Replace gameData entirely.
   * Use this when you have the full typed object after a move (avoids spread).
   * ⚠️  gameData must be plain serializable objects — no class instances.
   *     Storing a class instance here breaks Phase 2 (Redis) silently.
   */
  setGameData(roomId: string, gameData: BaseGameData): void {
    if (process.env.NODE_ENV !== 'production') assertSerializable(gameData, 'setGameData');
    const room = this.rooms.get(roomId);
    if (!room) return;
    room.gameData    = gameData;
    room.lastMoveAt  = Date.now();
    if (gameData.sessionId) {
      this.sessionRooms.set(gameData.sessionId, roomId);
    }
    this.persistRoom(room);
  }

  /**
   * Attach nested group structure and stamp groupId on each player.
   * groups: Array<Array<playerId>> — outer = sides, inner = teammates.
   */
  setGroups(roomId: string, groups: string[][]): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    room.groups = groups;
    groups.forEach((group, i) => {
      group.forEach(playerId => {
        const p = room.players.find(pl => pl.id === playerId);
        if (p) p.groupId = `g_${i}`;
      });
    });
    this.persistRoom(room);
  }

  /**
   * How many groups (sides) still have a player in the room, not counting `excludingPlayerId`. A group is a player on their own or
   * a team (the same rule as groupsFromPlayers: an unstamped player is a group of one). A match goes on while this is 2 or more.
   */
  groupsRemaining(roomId: string, excludingPlayerId?: string): number {
    const room = this.rooms.get(roomId);
    if (!room) return 0;
    return new Set(room.players.filter(p => p.id !== excludingPlayerId).map(p => p.groupId ?? p.id)).size;
  }

  getGroups(roomId: string): string[][] | null          { return this.rooms.get(roomId)?.groups ?? null; }
  getGroupIndex(roomId: string, playerId: string): number {
    const groups = this.rooms.get(roomId)?.groups;
    if (!groups) return -1;
    return groups.findIndex(g => g.includes(playerId));
  }

  switchTurn(roomId: string): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    room.currentTurn = (room.currentTurn + 1) % room.players.length;
    this.persistRoom(room);
  }

  setTurn(roomId: string, playerIndex: number): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    room.currentTurn = playerIndex % room.players.length;
    this.persistRoom(room);
  }

  endGame(roomId: string, winner?: string): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    room.state  = 'finished';
    room.winner = winner;
    try {
      const { clearAfkTimer } = require('../games/shared/multi/afk-timers');
      clearAfkTimer(roomId);
    } catch {}
    this.persistRoom(room);
    setTimeout(() => this.deleteRoom(roomId), 5_000);
  }

  deleteRoom(roomId: string): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    // Real-time cleanup hook, fired BEFORE the room record itself is torn
    // down below (so a hook implementation still has the option to read
    // `room` first if it ever needs to, though most just need the id).
    // No-op for any game that never called registerRealtimeGameType with
    // onRoomRemoved — every turn-based game, and any real-time game that
    // hasn't been updated yet, unaffected either way.
    const hook = roomRemovedHooks.get(room.gameType);
    if (hook) hook(roomId);

    room.spectators.forEach(s => this.spectatorSockets.delete(s.socketId));
    [...room.players, ...room.spectators].forEach(p => {
      this.playerRooms.delete(p.id);
      this.socketToPlayer.delete(p.socketId);
    });
    if (room.roomCode)        this.privateRooms.delete(this.privateRoomKey(room.roomCode, room.tenantId));
    if (room.gameData?.sessionId) this.sessionRooms.delete(room.gameData.sessionId as string);
    this.rooms.delete(roomId);
    this.persistDeleteRoom(roomId);
    // A room can be deleted while a player is still mid-disconnect-window
    // (e.g. the other player resigned first) — clean up any leftover
    // persisted forfeit-timer for this room's players so rehydrate() never
    // re-arms a timer pointing at a room that no longer exists.
    room.players.forEach(p => {
      const t = this.disconnectedPlayers.get(p.id);
      if (t) { clearTimeout(t.timeout); this.disconnectedPlayers.delete(p.id); }
      this.clearPersistedDisconnect(p.id);
    });
  }

  // ── Reconnection ────────────────────────────────────────────────────────

  handleDisconnect(socketId: string, reconnectWindow = 60_000): void {
    const playerId = this.socketToPlayer.get(socketId);
    if (!playerId) return;
    const roomId = this.playerRooms.get(playerId);
    if (!roomId)  return;
    const room = this.rooms.get(roomId);
    if (!room || room.state === 'finished') return;
    if (room.state === 'playing' && shouldPauseOnDisconnect(room)) room.state = 'paused';
    const disconnectedAt = Date.now();
    const timeout = setTimeout(() => this.onReconnectWindowExpired(playerId), reconnectWindow);
    this.disconnectedPlayers.set(playerId, { roomId, timeout });
    this.persistRoom(room);
    this.persistDisconnect(playerId, roomId, disconnectedAt, reconnectWindow);
    // 🔌 Connection-history write — the IN-GAME half. See
    // gaas/service.ts's updatePlayerConnectionInfo docstring for why
    // this and GroupMatchmaker's registerConnection/unregisterConnection
    // both write into the same session record — this is specifically
    // the "disconnected while an actual match was already running"
    // signal, which the matchmaking-phase registry alone can never
    // capture (it doesn't exist anymore by the time a room is live).
    // Fire-and-forget, dynamic import — a missed history write must
    // never be able to break a real disconnect/pause flow.
    const sessionId = room.gameData?.sessionId as string | undefined;
    if (sessionId) {
      import('../gaas/service').then(({ updatePlayerConnectionInfo }) =>
        updatePlayerConnectionInfo(sessionId, room.gameType as any, playerId, { disconnectedAt })
      ).catch(() => {});
    }
  }

  handleReconnect(playerId: string, newSocketId: string): boolean {
    const data = this.disconnectedPlayers.get(playerId);
    if (data) { clearTimeout(data.timeout); this.disconnectedPlayers.delete(playerId); }
    this.clearPersistedDisconnect(playerId);
    const roomId = data?.roomId ?? this.playerRooms.get(playerId);
    if (!roomId) return false;
    const room = this.rooms.get(roomId);
    if (!room || room.state === 'finished') return false;
    const player = room.players.find(p => p.id === playerId);
    if (!player) return false;
    this.socketToPlayer.delete(player.socketId);
    player.socketId = newSocketId;
    this.socketToPlayer.set(newSocketId, playerId);
    if (room.state === 'paused') room.state = 'playing';
    // 🔌 Same connection-history write, reconnect half — updates
    // socketId + connectedAt, matching exactly the original spec
    // (overwritten on reconnect, not appended as a new history entry).
    const reconnectSessionId = room.gameData?.sessionId as string | undefined;
    if (reconnectSessionId) {
      import('../gaas/service').then(({ updatePlayerConnectionInfo }) =>
        updatePlayerConnectionInfo(reconnectSessionId, room.gameType as any, playerId, { socketId: newSocketId, connectedAt: Date.now() })
      ).catch(() => {});
    }
    this.persistRoom(room);
    return true;
  }

  /**
   * A disconnected player's reconnect window ran out (also used for the
   * timers re-armed by rehydrate() after a restart). Removes them, and if
   * that ENDS the game — one player left standing — reports the result to
   * the tenant.
   *
   * 🐛 handlePlayerQuit alone ended such a game silently: endGame() only
   * sets room state, it never reports anything — every game's own handler
   * does that (safeMarkSessionEnded) where IT ends the game — and here no
   * game handler is involved at all. Nothing told the tenant the match was
   * over, so a staked player who dropped and never came back left both bets
   * stuck in 'placed' forever. This is deliberately NOT in handlePlayerQuit
   * itself: game:resign / AFK forfeits call that and already report through
   * their own handler, so reporting there too would send game.ended twice.
   *
   * Games in which others remain after the quit (3–4 player ludo/archery/
   * chkobe) just carry on and report at their normal end.
   */
  private onReconnectWindowExpired(playerId: string): void {
    const roomId = this.playerRooms.get(playerId);
    const room = roomId ? this.rooms.get(roomId) : undefined;
    const wasLive = !!room && (room.state === 'playing' || room.state === 'paused');

    this.handlePlayerQuit(playerId);

    if (!room || !wasLive || room.state !== 'finished') return;
    const winner = room.winner;

    try { disconnectForfeitHooks.get(room.gameType)?.(room.id, winner); }
    catch (err) { console.error(`[GameStateManager] disconnect-forfeit hook failed for ${room.gameType}:`, err); }

    if (!room.gameData?.sessionId) return; // no tenant session (training/unhosted) — nothing to report
    const roomIdForReport = room.id;
    const pgn = (room.gameData as { pgn?: string }).pgn;
    // Dynamic imports: the reporters import this module back, so a top-level
    // import would be circular. Chess keeps its own reporter because it also
    // records pgn/fen for the stored game.
    const report = room.gameType === 'chess'
      ? import('../games/chess/session').then(({ markSessionEnded }) => markSessionEnded(roomIdForReport, winner, 'disconnect', pgn))
      : import('../games/shared/lifecycle').then(({ safeMarkSessionEnded }) => safeMarkSessionEnded(roomIdForReport, room.gameType as any, winner, 'disconnect'));
    report.catch((err) => console.error(`[GameStateManager] reporting disconnect forfeit failed for room ${roomIdForReport}:`, err));
  }

  handlePlayerQuit(playerId: string): void {
    this.clearPersistedDisconnect(playerId);
    const roomId = this.playerRooms.get(playerId);
    if (!roomId) return;
    const room = this.rooms.get(roomId);
    if (!room)   return;
    if (room.state === 'playing' || room.state === 'paused') {
      room.players = room.players.filter(p => p.id !== playerId);
      this.playerRooms.delete(playerId);
      if (room.players.length === 0)             this.deleteRoom(roomId);
      else if (this.groupsRemaining(roomId) <= 1) this.endGame(roomId, room.players[0].id); // one group left: it has won
      else {
        room.currentTurn = room.currentTurn % room.players.length;
        room.state       = 'playing';
        this.persistRoom(room);
      }
    } else {
      this.deleteRoom(roomId);
    }
  }

  // ── Matchmaking ─────────────────────────────────────────────────────────

  addToMatchmaking(queue: MatchmakingQueue): void {
    const q   = this.matchmakingQueue.get(queue.gameType) ?? [];
    const idx = q.findIndex(e => e.playerId === queue.playerId);
    if (idx !== -1) q.splice(idx, 1);
    q.push(queue);
    this.matchmakingQueue.set(queue.gameType, q);
    this.persistQueue(queue.gameType);
  }

  removeFromMatchmaking(playerId: string, gameType: string): void {
    const q = this.matchmakingQueue.get(gameType) ?? [];
    this.matchmakingQueue.set(gameType, q.filter(e => e.playerId !== playerId));
    this.persistQueue(gameType);
  }

  removeFromMatchmakingBySocketId(socketId: string): void {
    for (const [game, q] of this.matchmakingQueue.entries()) {
      this.matchmakingQueue.set(game, q.filter(e => e.socketId !== socketId));
      this.persistQueue(game);
    }
  }

  getQueueEntryBySocketId(socketId: string): MatchmakingQueue | null {
    for (const q of this.matchmakingQueue.values()) {
      const e = q.find(e => e.socketId === socketId);
      if (e) return e;
    }
    return null;
  }

  getQueuePosition(playerId: string, gameType: string): number {
    return (this.matchmakingQueue.get(gameType) ?? []).findIndex(e => e.playerId === playerId);
  }

  findMatch(gameType: string, playerId: string): MatchmakingQueue | null {
    const q      = this.matchmakingQueue.get(gameType) ?? [];
    const player = q.find(e => e.playerId === playerId);
    if (!player) return null;

    const candidates = q.filter(e => {
      if (e.playerId === playerId)                                             return false;
      if (Math.abs((e.elo ?? 1200) - (player.elo ?? 1200)) > 200)              return false;
      if (player.sessionMode !== e.sessionMode)                                 return false;
      if (player.sessionMode === 'training')                                    return true;
      return player.tenantId === e.tenantId;
    });
    if (!candidates.length) return null;

    const match = candidates.reduce((best, cur) =>
      Math.abs((cur.elo ?? 1200) - (player.elo ?? 1200)) <
      Math.abs((best.elo ?? 1200) - (player.elo ?? 1200)) ? cur : best
    );
    this.removeFromMatchmaking(playerId, gameType);
    this.removeFromMatchmaking(match.playerId, gameType);
    return match;
  }

  // ── Rehydration (boot-time restore from Redis) ──────────────────────────
  //
  // Deliberately NOT restored:
  //  - socketToPlayer: every socketId from the previous process is dead —
  //    the process that held those TCP connections is gone. Clients
  //    reconnect via `game:reconnect`, which calls handleReconnect() and
  //    repopulates this map with the new, live socketId. Rehydrating stale
  //    socketIds here would just be wrong data sitting around until
  //    overwritten, with no upside.
  //  - The afk-timers.ts per-turn timer: its forfeit callback and warning
  //    event name are closures supplied by each game's socket-handlers.ts
  //    at the 17 startAfkTimer() call sites — not serializable data, so
  //    they can't be reconstructed from what's in Redis. The gap this
  //    leaves: a room that was mid-turn at the moment of restart has no
  //    AFK enforcement for that ONE turn. It's self-healing — the very
  //    next move (or the next reconnect flow) calls startAfkTimer() again
  //    exactly as it does today. If this gap ever needs closing, the fix
  //    is a small per-gameType registry mapping gameType → (afkConfig,
  //    forfeit-event-name) so rehydrate() can look up the right one
  //    instead of needing the closure itself — deliberately not building
  //    that now since nothing currently needs it.
  //
  // IS restored: the disconnect/reconnect grace-period timer
  // (handleDisconnect's "forfeit if they don't come back in
  // reconnectWindow ms" timeout). Unlike the AFK timer, its forfeit logic
  // (handlePlayerQuit) is generic — not a per-game closure — so it can be
  // safely re-armed with the correct remaining time, or fired immediately
  // if the window already elapsed while the process was down.
  //
  // ALSO restored: any game-specific class instance in gameData (e.g.
  // ArcheryEngine, LudoEngine), via the revive registry above. This was
  // added after discovering it the hard way — connect4/archery/chkobe/
  // ludo all store a live engine instance in gameData, which JSON.parse
  // here reduces to a plain object with no methods. Games whose move
  // logic already reconstructs a fresh engine from plain state on every
  // mutation (checkers, and connect4 as of the fix in COMPLETED.md) were
  // never actually broken by this; archery/chkobe/ludo call methods
  // directly on the stored instance, so without this, the first move in
  // a rehydrated room throws — and since nothing in server.ts catches an
  // uncaught exception globally (see PENDING.md — logged as a follow-up,
  // not fixed here), that's worse than a scoped failure.
  async rehydrate(): Promise<void> {
    if (!REDIS_ENABLED) return;
    const redis = getRedis();
    await connectRedis();

    let restoredRooms = 0;
    let endedRealtimeRooms = 0;
    const roomIds = await redis.sMembers(roomsIndexKey());
    for (const id of roomIds) {
      const raw = await redis.get(roomKey(id)) as string | null;
      if (!raw) { await redis.sRem(roomsIndexKey(), id); continue; }
      const room = JSON.parse(raw) as GameRoom;
      // Rebuild any game-specific class instances (e.g. ArcheryEngine)
      // BEFORE this room is stored back into the live Map — see the
      // "Rehydration revive registry" section above for why. A game that
      // never registered a reviver (nothing to revive, or the game
      // doesn't store a class instance in gameData at all) just no-ops.
      const revive = reviveRegistry.get(room.gameType);
      if (revive) {
        try {
          revive(room.gameData, room);
        } catch (e) {
          console.error(`[rehydrate] gameData revive failed for room=${room.id} gameType=${room.gameType}:`, e);
        }
      }

      // Real-time rooms have no tick loop and no persisted tick-level
      // state to resume into (docs/5/04) — restoring one as 'playing'
      // would leave a permanently broken room with nothing to ever end
      // it. End it here instead; a reconnecting client gets a clean
      // "room not found" and can requeue.
      if (isRealtimeGame(room.gameType) && room.state === 'playing') {
        room.state = 'finished';
        this.persistRoom(room);
        // Own log line, matching every other rehydrate branch (disconnect
        // timer re-arm/forfeit already log individually) — this branch
        // was silent before, which defeats the point of the #5c
        // Milestone 5 test this exists to support: confirming it
        // actually fired, not just trusting it did.
        console.log(`[rehydrate] real-time room=${room.id} gameType=${room.gameType} was 'playing' — ended instead of restored (no tick loop/state to resume into)`);
        restoredRooms++; // still counts as "found," just not restored live
        endedRealtimeRooms++;
        continue;
      }

      // Every socket from the previous process is gone, so any spectator entry is a ghost.
      room.spectators = [];
      this.rooms.set(room.id, room);
      for (const p of room.players) this.playerRooms.set(p.id, room.id);
      if (room.roomCode) this.privateRooms.set(this.privateRoomKey(room.roomCode, room.tenantId), room.id);
      if (room.gameData?.sessionId) this.sessionRooms.set(room.gameData.sessionId as string, room.id);
      restoredRooms++;
    }

    let restoredQueues = 0;
    const gameTypes = await redis.sMembers(mmQueuesIndexKey());
    for (const gt of gameTypes) {
      const raw = await redis.get(mmQueueKey(gt)) as string | null;
      if (!raw) { await redis.sRem(mmQueuesIndexKey(), gt); continue; }
      this.matchmakingQueue.set(gt, JSON.parse(raw));
      restoredQueues++;
    }

    let rearmedTimers = 0, immediateForfeits = 0;
    const discPlayerIds = await redis.sMembers(discIndexKey());
    for (const playerId of discPlayerIds) {
      const raw = await redis.get(discKey(playerId)) as string | null;
      if (!raw) { await redis.sRem(discIndexKey(), playerId); continue; }
      const { roomId, disconnectedAt, reconnectWindow } = JSON.parse(raw) as
        { roomId: string; disconnectedAt: number; reconnectWindow: number };
      const room = this.rooms.get(roomId);
      if (!room || room.state === 'finished') {
        this.clearPersistedDisconnect(playerId);
        continue;
      }
      const remaining = reconnectWindow - (Date.now() - disconnectedAt);
      if (remaining <= 0) {
        console.log(`[rehydrate] disconnect window already expired for player=${playerId}, forfeiting now`);
        this.onReconnectWindowExpired(playerId);
        immediateForfeits++;
      } else {
        console.log(`[rehydrate] re-arming disconnect timer for player=${playerId} (${Math.round(remaining / 1000)}s remaining)`);
        const timeout = setTimeout(() => this.onReconnectWindowExpired(playerId), remaining);
        this.disconnectedPlayers.set(playerId, { roomId, timeout });
        rearmedTimers++;
      }
    }

    console.log(
      `[rehydrate] restored ${restoredRooms} room(s) (${endedRealtimeRooms} real-time room(s) ended, not restored), ` +
      `${restoredQueues} matchmaking queue(s), ` +
      `re-armed ${rearmedTimers} disconnect timer(s), forfeited ${immediateForfeits} already-expired disconnect(s). ` +
      `Note: AFK per-turn timers are NOT re-armed — see rehydrate() docstring.`
    );
  }
}

// ── Singleton ──────────────────────────────────────────────────────────────

const g = globalThis as any;
if (!g.__gameStateManager) g.__gameStateManager = new MultiGameStateManager();

/**
 * The single room store for the entire server.
 *
 * Typed as RoomStore (the interface). Reads and writes both go through the
 * in-memory Maps in MultiGameStateManager, synchronously, exactly as
 * before — Phase 2 (PENDING.md #5) did NOT swap this for an async
 * Redis-backed implementation. That path was evaluated and rejected: every
 * RoomStore method here is synchronous, and real Redis calls are network
 * I/O, so a literal "swap the implementation" would require making every
 * method return a Promise and adding `await` at all 187 call sites across
 * 27 files with no test coverage to catch a missed one. Instead,
 * MultiGameStateManager now *also* write-through persists every mutation
 * to Redis (see the "Write-through persistence" section above) and
 * restores from it on boot via rehydrate(). Reads stay synchronous; only
 * restart-survival is new. See rehydrate()'s docstring for what is and
 * isn't restored, and src/lib/redis/client.ts for the shutdown-drain
 * mechanism that makes this safe across deploys, not just crashes.
 *
 * Survives Next.js hot reloads via globalThis, same as before.
 *
 * Always import this — never instantiate MultiGameStateManager directly.
 */
export const gameStateManager: RoomStore = g.__gameStateManager;

/** @deprecated Use gameStateManager */
export const multiGameStateManager = gameStateManager;

/**
 * Boot-time restore from Redis. Call once, before the HTTP/Socket.IO
 * server starts accepting connections — see server.ts. Exported separately
 * from the RoomStore interface since it's a boot-lifecycle concern, not
 * part of the room-store contract game handlers depend on.
 */
export async function rehydrateGameState(): Promise<void> {
  return (g.__gameStateManager as MultiGameStateManager).rehydrate();
}

// Re-export RoomStore so game handlers can type their dependencies correctly
// without importing from two files.
export type { RoomStore };