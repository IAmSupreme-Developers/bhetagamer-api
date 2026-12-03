/**
 * Connects GameRoomRuntime (game-room-runtime.ts) to actual Socket.IO
 * events. Real implementation of docs/5/07-socket-wiring.md's design.
 *
 * Corrected once already, and the correction is worth restating exactly
 * since it happened in two stages, not one:
 *
 * Stage 1 (docs/5/07's original sketch): a single function attaching its
 * own `namespace.on('connection', ...)` once per ROOM. Wrong — checked
 * shared/multi/socket-base.ts and found the real pattern registers a
 * connection handler once per NAMESPACE, not once per room. Fixed by
 * moving to a namespace-level registration.
 *
 * Stage 2 (this file's first real version): registerRealtimeHandlers took
 * (namespace, getRuntime) and owned its OWN `namespace.on('connection',
 * ...)` internally. Still wrong, in a subtler way — re-read
 * registerBaseHandlers' actual signature
 * (`registerBaseHandlers(socket, namespace, game, ...)`) and confirmed it
 * takes an ALREADY-CONNECTED socket as its first parameter. It does NOT
 * manage its own connection subscription — the CALLER owns exactly one
 * `namespace.on('connection', socket => {...})`, and calls
 * registerBaseHandlers(socket, ...) from inside it, per-connection. This
 * file's first version had the right namespace-vs-room scope but the
 * wrong shape (self-managing the subscription instead of being called
 * per-socket by the caller). Fixed now to match exactly:
 * registerRealtimeHandlers(socket, namespace, getRuntime) — same
 * parameter order as registerBaseHandlers, called from inside the
 * caller's own connection handler.
 *
 * wireRuntimeBroadcasts() is unaffected by either correction — it was
 * never about connection handling, it's called once per room at room
 * creation, not per socket.
 */

import type { Socket, Namespace } from 'socket.io';
import { requireSession, isAuthorizedPlayer } from '@/lib/socket/session-auth';
import { gameStateManager } from '../../../game-engine-multi/GameStateManager';
import type { GameRoomRuntime } from './game-room-runtime';
import { replyReconnectFailed } from '../multi/reconnect';

/**
 * Registers the shared real-time socket contract for one connected
 * socket. Call from inside the caller's own
 * `namespace.on('connection', socket => {...})` — exactly where and how
 * `registerBaseHandlers(socket, namespace, game, ...)` gets called for
 * turn-based games. Do not call this more than once per socket.
 */
export function registerRealtimeHandlers<TState, TInput, TConfig>(
  socket: Socket,
  namespace: Namespace,
  getRuntime: (roomId: string) => GameRoomRuntime<TState, TInput, TConfig> | undefined,
): void {

  // Deliberately does NOT accept a client-supplied playerId at all —
  // stricter than game:resign's pattern (which trusts data.playerId
  // then separately checks socketId ownership as defense in depth).
  // Here there's no client-claimed identity to validate against in
  // the first place: playerId always comes straight from the
  // handshake-verified session (docs/5/03's rule — the server derives
  // identity, never accepts a client's claim about it).
  socket.on('game:input', (data: { roomId: string; input: TInput }) => {
    const session = requireSession(socket);
    if (!session) { socket.emit('error', { message: 'Unauthorized' }); return; }
    const runtime = getRuntime(data.roomId);
    if (!runtime) return; // room doesn't exist (anymore) — drop silently, same posture as an invalid move
    runtime.handleInput(session.playerId, data.input);
  });

  // Mirrors shared/multi/socket-base.ts's game:reconnect handler
  // almost exactly (same isAuthorizedPlayer check, same
  // handleReconnect() call, same socket.join) — the one real
  // difference is the reply payload: turn-based sends board/turn/
  // moveHistory, this sends the runtime's current snapshot instead.
  // No history replay needed — see docs/5/02's "Reconnect" section for
  // why a snapshot alone is already a complete resume point for a
  // real-time room, unlike turn-based reconnect.
  socket.on('game:reconnect', (data: { playerId: string }) => {
    if (!isAuthorizedPlayer(socket, data.playerId)) {
      socket.emit('error', { message: 'playerId not recognized for this session' });
      return;
    }
    const success = gameStateManager.handleReconnect(data.playerId, socket.id);
    if (!success) { replyReconnectFailed(socket); return; }
    const room = gameStateManager.getRoomByPlayerId(data.playerId);
    if (!room) { replyReconnectFailed(socket); return; }
    socket.join(room.id);

    const runtime = getRuntime(room.id);
    socket.emit('game:reconnected', {
      roomId: room.id,
      playerId: data.playerId,
      snapshot: runtime?.getStateSnapshot(data.playerId) ?? null,
      ...(runtime?.getReconnectPayload(data.playerId) as object ?? {}),
    });
    namespace.to(room.id).emit('player:reconnected', { playerId: data.playerId });
  });

  // gameStateManager.handleDisconnect() is already realtime-aware as
  // of PENDING.md #5c (registerRealtimeGameType's DisconnectPolicy) —
  // defaults to 'continue', so this does NOT pause the room the way
  // the turn-based disconnect handler does. No AFK timer to clear
  // here either — that concept doesn't exist for real-time rooms
  // (docs/5/01's corrected version — presence is handled entirely by
  // this same disconnect/reconnect grace-period mechanism, not a
  // separate heartbeat system).
  socket.on('disconnect', () => {
    const room = gameStateManager.getRoomBySocketId(socket.id);
    if (!room) return;
    namespace.to(room.id).emit('player:disconnected', { playerId: room.players.find(p => p.socketId === socket.id)?.id });
    gameStateManager.handleDisconnect(socket.id, 60_000);
  });
}

/**
 * Wires ONE room's runtime to broadcast its events. Call once, right
 * after GameRoomRuntime.start() — not per socket, not per connection.
 *
 * Listens on the runtime's own EventBus (game-room-runtime.ts emits
 * 'state:changed' from the turn-based/resolution-phase path, 'tick:
 * complete' from the realtime path, 'game:over' from either) — this
 * function doesn't know or care which pacing model produced the event,
 * same "the shared layer never knows game rules" principle as
 * everything else in shared/.
 */
export function wireRuntimeBroadcasts<TState, TInput, TConfig>(
  namespace: Namespace,
  roomId: string,
  runtime: GameRoomRuntime<TState, TInput, TConfig>,
): void {
  runtime.bus.on('state:changed', () => {
    namespace.to(roomId).emit('game:state', runtime.getStateSnapshot());
  });

  runtime.bus.on('tick:complete', () => {
    namespace.to(roomId).emit('realtime:snapshot', runtime.getStateSnapshot());
  });

  runtime.bus.on('game:over', (e) => {
    namespace.to(roomId).emit('game:over', (e as unknown as { result: unknown }).result);
  });

  // Generic passthrough for 'player:hit' — any real-time engine that
  // emits this (fight-arena's FightArenaEngine does) gets it relayed to
  // clients automatically. Without this, a client can only infer a hit
  // happened by diffing health between successive realtime:snapshot
  // payloads — imprecise for anything wanting to trigger an effect at
  // the actual moment of impact (a hit-spark, a sound, screen shake).
  runtime.bus.on('player:hit', (e) => {
    namespace.to(roomId).emit('player:hit', e);
  });
}