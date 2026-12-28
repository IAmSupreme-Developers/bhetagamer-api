import type { Namespace } from 'socket.io';
import { Chess } from 'chess.js';
import { gameStateManager } from '@/lib/game-engine-multi/GameStateManager';
import { DEFAULT_CONFIG, afterMove, replay, tryMove } from '@beta-gamer/chess';
import type { ChessAction, ChessConfig, MoveInput } from '@beta-gamer/chess';
import { startMoveTimer } from './timers';
import type { ChessGameData } from './types';

export type EmitGameOver = (roomId: string, payload: { winner?: string; reason: string; pgn?: string }) => void;

export type PlayResult = { ok: true; san: string } | { ok: false; error: string };

/**
 * The `pgn` field stored on the room and sent in `game:over` and the `game.ended` webhook: the WHOLE game, move by move, built from the
 * moves played. (Until 28 Dec 2026 it held only the last move with a FEN header, because the server rebuilt the game from the FEN for
 * every move and chess.js forgot the earlier ones; the owner approved fixing it. The field name and where it is sent are unchanged.)
 */
export function wholeGamePgn(actions: ReadonlyArray<ChessAction>): string {
  const sans = actions.filter((a): a is Extract<ChessAction, { type: 'move' }> => a.type === 'move').map((a) => a.move as string);
  return (replay(sans) ?? new Chess()).pgn();
}

/**
 * Play one move for `playerId`: the whole of what the `game:move` handler has always done after its socket checks, in one place so the
 * AFK timer can play an automatic move through exactly the same path. The rules come from @beta-gamer/chess (which uses chess.js), and
 * so does the clock arithmetic: the time taken comes off the mover's clock, the increment is added, and a move that takes all the time
 * loses on time.
 *
 * Error strings are the ones chess has always sent. `auto` marks a move the server played for an AFK player.
 */
export function playMove(
  namespace: Namespace, emitGameOver: EmitGameOver, roomId: string, playerId: string, input: MoveInput, opts: { auto?: boolean } = {},
): PlayResult {
  const room = gameStateManager.getRoom(roomId);
  if (!room) return { ok: false, error: 'Room not found' };
  if (room.state !== 'playing') return { ok: false, error: 'Game is not in progress' };

  const player = room.players[room.currentTurn];
  if (player.id !== playerId) return { ok: false, error: 'Not your turn' };

  const gameData = room.gameData as ChessGameData;
  const config: ChessConfig = gameData.config ?? DEFAULT_CONFIG;

  // Threefold repetition needs the moves played so far (a FEN alone cannot show that a position came up before), so they are passed in.
  // A room without a log, or whose log does not lead to its position, is read from the FEN alone, as every room used to be.
  const earlier = gameData.setup && gameData.actions
    ? gameData.actions.filter((a): a is Extract<ChessAction, { type: 'move' }> => a.type === 'move').map((a) => a.move as string)
    : undefined;
  let moved = tryMove(gameData.fen, input, { earlier, repetition: config.repetition });
  if (!moved.ok && moved.reason === 'bad_fen' && earlier) moved = tryMove(gameData.fen, input);
  if (!moved.ok) return { ok: false, error: 'Invalid move' };

  const now = Date.now();
  const elapsed = now - gameData.lastMoveTime;
  // Clocks are kept by player id (as they always were); the package does the arithmetic on a white/black pair.
  const mover = room.currentTurn === 0 ? 'white' : 'black';
  const t = afterMove({ white: 0, black: 0, [mover]: gameData.playerTimers[player.id] }, mover, elapsed, config);
  const updatedTimers = { ...gameData.playerTimers, [player.id]: t.clocks[mover] };

  // Everything is set on the data BEFORE the save: updateGameState copies what it is given.
  const autoMoves = { ...(gameData.autoMoves ?? {}), [player.id]: opts.auto ? (gameData.autoMoves?.[player.id] ?? 0) + 1 : 0 };
  const action: ChessAction = { type: 'move', move: moved.move.san, elapsedMs: Math.max(0, elapsed), ...(opts.auto ? { auto: true } : {}) };
  const actions = [...(gameData.actions ?? []), action];
  const pgn = wholeGamePgn(actions);

  const newData: ChessGameData = {
    fen: moved.fen, pgn,
    isCheck: moved.isCheck, isCheckmate: moved.isCheckmate,
    isDraw: moved.isDraw, isStalemate: moved.isStalemate,
    playerTimers: updatedTimers, lastMoveTime: now,
    afkTimeoutEnabled: gameData.afkTimeoutEnabled, sessionId: gameData.sessionId,
    autoMoves, actions,
  };

  gameStateManager.updateGameState(roomId, newData, {
    from: moved.move.from, to: moved.move.to, piece: moved.move.piece, san: moved.move.san, playerId,
  });

  // Clock ran out on this move
  if (t.flagged) {
    const winner = room.players[room.currentTurn === 0 ? 1 : 0];
    gameStateManager.endGame(roomId, winner.id);
    emitGameOver(roomId, { winner: winner.id, reason: 'timeout', pgn });
    return { ok: true, san: moved.move.san };
  }

  gameStateManager.switchTurn(roomId);
  startMoveTimer(roomId, namespace);

  namespace.to(roomId).emit('game:move:made', {
    move: moved.move, fen: moved.fen, currentTurn: room.currentTurn,
    isCheck: newData.isCheck, moveHistory: room.moveHistory, playerTimers: newData.playerTimers,
    ...(opts.auto ? { auto: true } : {}),
  });
  namespace.to(roomId).emit('chess:afk_warning_cleared');

  if (moved.result) {
    const winner = moved.result.winner ? player.id : undefined;
    gameStateManager.endGame(roomId, winner);
    emitGameOver(roomId, { winner, reason: moved.result.reason, pgn });
  }
  return { ok: true, san: moved.move.san };
}
