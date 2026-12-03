/**
 * docs/5/05-pilot-plan.md entry point. Milestone 3 update, worth stating
 * plainly since it corrects something said earlier in conversation, not
 * just in a doc: through Milestone 2, `pilot:start` always created a
 * brand-new SOLO room per connection — "open a second tab to see a
 * second dot" was claimed but never actually true, since two tabs were
 * always in two separate, mutually invisible rooms. Fixed here: a real
 * two-player waiting-room join, needed for shooting to mean anything
 * (there was never another player in range to hit).
 *
 * Still not real matchmaking (GroupMatchmaker) — a simple in-memory
 * "one waiting room at a time" queue of exactly one, which is all this
 * pilot needs. Real matchmaking is a later step once this pipe itself
 * is proven, same reasoning as everything else deferred in this track.
 */

import type { Server as SocketIOServer } from 'socket.io';
import { attachSessionAuth, requireSession } from '@/lib/socket/session-auth';
import { gameStateManager, registerRealtimeGameType } from '../../game-engine-multi/GameStateManager';
import type { GameRoom, Player } from '../../game-engine-multi/GameStateManager';
import { GameRoomRuntime } from '../shared/engine/game-room-runtime';
import { registerRealtimeHandlers, wireRuntimeBroadcasts } from '../shared/engine/socket-wiring';
import { DummyRealtimeEngine, type DummyState, type DummyInput, type DummyConfig } from './DummyEngine';

const GAME = 'pilot-realtime';
const PLAYER_COUNT = 2;

registerRealtimeGameType(GAME);

const runtimes = new Map<string, GameRoomRuntime<DummyState, DummyInput, DummyConfig>>();

// At most one room waiting for its second player at a time — intentionally
// this simple, see file docstring. Cleared the moment a second player
// joins, or if the waiting room's socket disconnects before that happens
// (guarded via gameStateManager.getRoom returning undefined for a
// meanwhile-deleted room, not tracked explicitly here).
let waitingRoomId: string | null = null;

export function initializePilotRealtimeHandlers(io: SocketIOServer): void {
  const ns = io.of(`/${GAME}`);
  attachSessionAuth(ns);

  ns.on('connection', (socket) => {
    registerRealtimeHandlers(socket, ns, (roomId) => runtimes.get(roomId));

    socket.on('pilot:start', () => {
      const session = requireSession(socket);
      if (!session) { socket.emit('error', { message: 'Unauthorized' }); return; }

      const player: Player = { id: session.playerId, socketId: socket.id, username: 'pilot' };
      let room: GameRoom;

      // Temporary diagnostic logging — remove once matching is confirmed
      // working. Shows exactly which branch each connection takes and
      // why, since re-reading the logic in isolation wasn't enough to
      // confirm or rule out the reported "always creates a new match"
      // symptom without seeing it happen live.
      console.log(`[pilot-realtime] pilot:start playerId=${player.id} currentWaitingRoomId=${waitingRoomId ?? 'none'}`);

      const waiting = waitingRoomId ? gameStateManager.getRoom(waitingRoomId) : undefined;
      console.log(`[pilot-realtime] looked up waitingRoomId=${waitingRoomId ?? 'none'} → found=${!!waiting} players=${waiting?.players.length ?? 'n/a'}`);

      if (waiting && waiting.players.length < PLAYER_COUNT) {
        console.log(`[pilot-realtime] JOINING existing room=${waiting.id} as player 2`);
        // Capture the existing groups BEFORE addPlayerToRoom mutates
        // `waiting.players` in place (same object reference as what's
        // in gameStateManager's Map — reading it after mutation would
        // double-count the player just added).
        const existingGroups = waiting.players.map(p => [p.id]);
        gameStateManager.addPlayerToRoom(waiting.id, player);
        gameStateManager.setGroups(waiting.id, existingGroups.concat([[player.id]]));
        socket.join(waiting.id);
        room = gameStateManager.getRoom(waiting.id)!;
        waitingRoomId = null;
      } else {
        // No one waiting (or the old waiting room is gone) — become player 1.
        room = gameStateManager.createRoom(GAME, PLAYER_COUNT, player);
        socket.join(room.id);
        waitingRoomId = room.id;
        console.log(`[pilot-realtime] CREATED new room=${room.id}, now waiting`);
      }

      console.log(`[pilot-realtime] room=${room.id} now has ${room.players.length}/${PLAYER_COUNT} players`);

      if (room.players.length === PLAYER_COUNT) {
        console.log(`[pilot-realtime] starting runtime for room=${room.id}`);
        const engine = new DummyRealtimeEngine();
        const runtime = new GameRoomRuntime<DummyState, DummyInput, DummyConfig>(room.id, engine, gameStateManager);
        runtimes.set(room.id, runtime);
        wireRuntimeBroadcasts(ns, room.id, runtime);
        const groups = gameStateManager.getGroups(room.id) ?? room.players.map(p => [p.id]);
        runtime.start(groups, { bounds: { width: 400, height: 400 } });
      }

      socket.emit('pilot:started', {
        roomId: room.id,
        waiting: room.players.length < PLAYER_COUNT,
      });
    });
  });
}