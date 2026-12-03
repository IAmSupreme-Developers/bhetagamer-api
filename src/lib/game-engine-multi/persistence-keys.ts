/**
 * Key shape for the write-through cache (PENDING.md #5 Phase 2).
 *
 * Deliberately minimal: only what can't be *derived* from something else
 * is a separate key. `playerRooms`, `privateRooms`, and `sessionRooms` in
 * GameStateManager are all just indexes into `rooms` — rebuilt on
 * rehydrate by iterating the restored rooms, not persisted separately.
 * That's fewer keys to keep consistent with each other, and one less way
 * for a partial write to leave Redis internally contradictory.
 *
 * `socketToPlayer` is NOT persisted at all — see the note in
 * GameStateManager.rehydrate() for why (every socket id is dead the
 * instant the process that held the connection exits).
 */

const PREFIX = process.env.REDIS_KEY_PREFIX || 'bg';

export const roomKey = (roomId: string) => `${PREFIX}:room:${roomId}`;
export const roomsIndexKey = () => `${PREFIX}:rooms:index`;

export const mmQueueKey = (gameType: string) => `${PREFIX}:mmqueue:${gameType}`;
export const mmQueuesIndexKey = () => `${PREFIX}:mmqueue:index`;

// Pending "player disconnected, forfeit if they don't reconnect within
// reconnectWindow" timers — see handleDisconnect/rehydrate.
export const discKey = (playerId: string) => `${PREFIX}:disc:${playerId}`;
export const discIndexKey = () => `${PREFIX}:disc:index`;
