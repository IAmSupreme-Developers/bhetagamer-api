import type { BaseGameData } from '../../game-engine-multi/GameStateManager';
import type { DrawOffer } from '../shared/multi/seat-guards';

// Never store a chess.js `Chess` instance here — chess.js keeps internal
// BigInt state (Zobrist hashing), and BigInt has no JSON representation,
// so GameStateManager.updateGameState's serializability check throws the
// instant a room holding one is persisted (crashed every match-start and
// every move). `fen` is the plain, serializable source of truth; every
// handler reconstructs `new Chess(fen)` locally when it needs to call
// chess.js methods, the same way checkers rebuilds its engine from `board`.
export interface ChessGameData extends BaseGameData {
  fen: string;
  pgn: string;
  isCheck: boolean;
  isCheckmate: boolean;
  isDraw: boolean;
  isStalemate: boolean;
  playerTimers: Record<string, number>; // playerId → ms remaining
  lastMoveTime: number;
  afkTimeoutEnabled: boolean;
  sessionId?: string;
  /** A draw offered and not yet accepted: who made it, and how many moves had been played. See drawAcceptError. */
  drawOffer?: DrawOffer;
}
