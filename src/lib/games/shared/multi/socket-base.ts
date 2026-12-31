import { Socket, Namespace } from 'socket.io';
import { v4 as uuidv4 } from 'uuid';
import { isAuthorizedPlayer, requireSession } from '@/lib/socket/session-auth';
import { gameStateManager, Player } from '../../../game-engine-multi/GameStateManager';
import type { BaseGameData } from '../../../game-engine-multi/GameStateManager';
import { clearAfkTimer, afkState } from './afk-timers';
import { holdsSeat, publicPlayers } from './seat-guards';
import { replyReconnectFailed } from './reconnect';

/**
 * True only when `playerId` is a seat in `room` that THIS socket holds.
 *
 * The handshake (attachSessionAuth) proves the socket has a valid token, but
 * says nothing about the `playerId` a client puts in an event payload — and
 * every player's id is broadcast to the whole room in `players`. A move
 * handler that only checks "is this id the one whose turn it is" therefore
 * lets any connected socket act for whoever's turn it is. Call this before
 * acting on a client-supplied playerId; same guarantee chess's game:move
 * gets from its `player.socketId !== socket.id` check.
 */
export function ownsSeat(socket: Socket, room: { players: Player[] }, playerId: string): boolean {
  return holdsSeat(room.players, socket.id, playerId);
}

/**
 * Tells everyone in the room (players and spectators alike) how many people are
 * watching. A count only — never who, so a player can't identify their viewers.
 */
function emitSpectatorCount(namespace: Namespace, room: { id: string; spectators: unknown[] }): void {
  namespace.to(room.id).emit('spectators:count', { roomId: room.id, count: room.spectators.length });
}

/**
 * Registers game:spectate and game:spectate:leave. Shared by every game that
 * supports spectating — registerBaseHandlers calls it, and chess (which has its
 * own handler set) calls it directly — so joining, leaving and cleanup behave
 * identically everywhere.
 *
 * `joinState` supplies the per-game part of the game:spectate:joined payload;
 * the default suits games that keep a `board` in gameData.
 *
 * Pair with cleanupSpectatorOnDisconnect() in the game's own 'disconnect' handler.
 */
export function registerSpectatorHandlers(
  socket: Socket,
  namespace: Namespace,
  joinState: (room: { gameData: BaseGameData & Record<string, any> }) => Record<string, unknown> = (room) => ({ board: room.gameData.board }),
): void {

  socket.on('game:spectate', (data: { roomId: string; username: string }) => {
    // Step 1 — "is this socket holding ANY valid token for this game?"
    // (checked at handshake by attachSessionAuth). This is necessary but
    // NOT sufficient: a pool token is a pool token whether it was minted
    // for room-A or room-B. This alone doesn't prove the caller belongs
    // in THIS room, just that they're a legitimate pool player somewhere.
    const session = requireSession(socket);
    if (!session) { socket.emit('error', { message: 'Unauthorized' }); return; }
    const room = gameStateManager.getRoom(data.roomId);
    if (!room) { socket.emit('error', { message: 'Room not found' }); return; }

    // Step 2 — "is this socket's token for THIS room specifically?"
    // room.gameData.sessionId is the sessionId the room was created under.
    // session.sessionId is the sessionId baked into the caller's
    // *verified* token (can't be spoofed — checked at handshake, not read
    // from this event's payload). They must match.
    //
    // Example: Alice is mid-match in room-A (her token's sessionId is
    // "sess-A"). Without this check she could call
    //   socket.emit('game:spectate', { roomId: 'room-B', username: 'Alice' })
    // and read out Carol vs Dave's live board in room-B, just by knowing
    // room-B's id — she was never invited to or part of that match. With
    // this check, "sess-A" !== room-B's sessionId ("sess-B") → rejected.
    // A spectator token minted for room-B's session (POST
    // /v1/rooms/:roomId/spectate) carries "sess-B", so it passes.
    const roomSessionId = room.gameData?.sessionId;
    if (!roomSessionId || roomSessionId !== session.sessionId) {
      socket.emit('error', { message: 'Not authorized to spectate this session' });
      return;
    }

    // A seated player's socket is already in the room and already receives every
    // broadcast. Letting it "spectate" too would only muddle the two roles — and
    // leaving later would drop it out of its own match's room.
    if (room.players.some(p => p.socketId === socket.id)) {
      socket.emit('error', { message: 'Players cannot spectate their own match' });
      return;
    }

    // Switching rooms (or repeating the call) replaces this socket's entry rather than adding a second.
    const previous = gameStateManager.removeSpectatorBySocketId(socket.id);
    if (previous && previous.id !== room.id) {
      socket.leave(previous.id);
      emitSpectatorCount(namespace, previous);
    }

    const spectator: Player = { id: uuidv4(), socketId: socket.id, username: data.username };
    gameStateManager.addSpectator(data.roomId, spectator);
    socket.join(data.roomId);
    socket.emit('game:spectate:joined', {
      roomId: data.roomId, players: publicPlayers(room.players),
      ...joinState(room),
      currentTurn: room.currentTurn, moveHistory: room.moveHistory,
      spectatorCount: room.spectators.length,
    });
    emitSpectatorCount(namespace, room);
  });

  socket.on('game:spectate:leave', () => {
    const room = gameStateManager.removeSpectatorBySocketId(socket.id);
    if (!room) return;
    socket.leave(room.id);
    socket.emit('game:spectate:left', { roomId: room.id });
    emitSpectatorCount(namespace, room);
  });
}

/**
 * Call at the top of a game's 'disconnect' handler: removes this socket from
 * whatever room it was spectating so the room doesn't keep a ghost viewer.
 * A no-op for sockets that weren't spectating.
 */
export function cleanupSpectatorOnDisconnect(socket: Socket, namespace: Namespace): void {
  const room = gameStateManager.removeSpectatorBySocketId(socket.id);
  if (room) emitSpectatorCount(namespace, room);
}

/**
 * Registers shared socket events for multi-player turn-based games:
 * resign, spectate, reconnect, afk:check, disconnect.
 *
 * `spectatorJoinState` is the per-game part of what a spectator receives when they join (the default suits games that keep a
 * `board` in gameData). It is sent to people who are NOT playing, so it must never contain a player's private information
 * (a hand, a hidden card): build it from the game's public state only.
 */
export function registerBaseHandlers(
  socket: Socket,
  namespace: Namespace,
  game: string,
  onGameOver: (roomId: string, winner: string | undefined, reason: string) => void,
  onReconnectExtra?: (socket: Socket, room: any) => Record<string, unknown>,
  onDisconnectNoRoom?: (socketId: string) => void,
  spectatorJoinState?: (room: { gameData: BaseGameData & Record<string, any> }) => Record<string, unknown>,
  /**
   * For a game that keeps its OWN list of seats (ludo, chkobe) and has more than two. Games with two seats never need it.
   *  - onSeatLeft: take the seat out of the game when someone resigns and the match goes on (two or more groups still in it), or the
   *    game keeps waiting for a player who has left. Called after the room has already dropped them. Not called when the resignation
   *    ends the match.
   *  - holdsPlace: true when the player has already secured a finishing place. Leaving then costs them nothing: their stake is not
   *    forfeited, they are paid their place when the match ends.
   */
  seats?: {
    onSeatLeft?: (roomId: string, playerId: string) => void;
    holdsPlace?: (roomId: string, playerId: string) => boolean;
  },
): void {

  socket.on('game:resign', (data: { roomId: string; playerId: string }) => {
    const room = gameStateManager.getRoom(data.roomId);
    if (!room) return;
    const resigner = room.players.find(p => p.id === data.playerId);
    // Previously trusted data.playerId with no ownership check at all.
    if (!resigner || resigner.socketId !== socket.id) {
      socket.emit('error', { message: 'Not your seat' });
      return;
    }
    // Read before the room drops them: who they are to the tenant, and whether they have already secured a place.
    const resignerSessionId = (room.gameData as { playerSessionIds?: Record<string, string> } | undefined)?.playerSessionIds?.[data.playerId];
    const holdsPlace = seats?.holdsPlace?.(data.roomId, data.playerId) ?? false;
    clearAfkTimer(data.roomId);
    // Resigning is a forfeit. The match goes on while two or more groups (sides: a player alone, or a team) are still in it and
    // ends when one group is left: with two players that is at once, with three or four it is not.
    gameStateManager.handlePlayerQuit(data.playerId);
    const updated = gameStateManager.getRoom(data.roomId);
    if (updated?.state === 'finished') {
      onGameOver(data.roomId, updated.winner ?? updated.players[0]?.id, 'resignation');
    } else if (updated) {
      seats?.onSeatLeft?.(data.roomId, data.playerId);
      socket.leave(data.roomId); // after the announcement, which they receive too: from now on they hear nothing from this match
      // The match goes on without them, so the tenant is told NOW (the match-end report would come much later, or never if the others
      // wait): a tenant that holds a stake for this player can settle it as lost and free them. Not sent when the match ends with this
      // resignation (the match-end report says it all), nor for a player who already holds a paid place. Additive: a new event.
      if (resignerSessionId && !holdsPlace) {
        import('../../../gaas/events').then(({ dispatchWebhook }) =>
          dispatchWebhook({ sessionId: resignerSessionId, game: game as any, event: 'player.resigned', extra: { matchId: data.roomId, playerId: data.playerId, reason: 'resignation' } })
        ).catch(() => {});
      }
    }
  });

  registerSpectatorHandlers(socket, namespace, spectatorJoinState);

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
    const extra = onReconnectExtra ? onReconnectExtra(socket, room) : {};
    socket.emit('game:reconnected', {
      roomId: room.id, playerId: data.playerId, players: publicPlayers(room.players),
      board: room.gameData.board,
      currentTurn: room.currentTurn, moveHistory: room.moveHistory,
      afkWarning: afkState.get(room.id) ?? null,
      ...extra,
    });
    namespace.to(room.id).emit('player:reconnected', { playerId: data.playerId });
  });

  socket.on('afk:check', (data: { roomId: string }) => {
    socket.emit('afk:status', afkState.get(data.roomId) ?? null);
  });

  socket.on('disconnect', () => {
    console.log(`[${game}] disconnect ${socket.id}`);
    cleanupSpectatorOnDisconnect(socket, namespace);
    const room = gameStateManager.getRoomBySocketId(socket.id);
    if (room) {
      clearAfkTimer(room.id);
      namespace.to(room.id).emit('player:disconnected', { playerId: room.players.find(p => p.socketId === socket.id)?.id });
      gameStateManager.handleDisconnect(socket.id, 60_000);

      const player = room.players.find(p => p.socketId === socket.id);
      const sessionId = room.gameData?.sessionId;
      if (sessionId && player) {
        const remaining = room.players.map(p => ({ id: p.id, displayName: p.username }));
        import('../../../gaas/events').then(({ dispatchWebhook }) =>
          dispatchWebhook({ sessionId, game: game as any, event: 'player.left', extra: { matchId: room.id, playerId: player.id, players: remaining } })
        ).catch(() => {});
      }
    } else {
      onDisconnectNoRoom?.(socket.id);
    }
  });
}
