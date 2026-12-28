export type Color = 'white' | 'black';

/** Everything a tenant (or the server's own default) can set for one chess match. See resolveChessConfig. */
export interface ChessConfig {
  /** Each side's clock at the start, ms. */
  initialMs: number;
  /** Added to the mover's clock after each move that does not flag, ms. 0 = no increment (today's behaviour). */
  incrementMs: number;
  /** How long a player may sit on their turn before the AFK warning, ms. */
  afkWarnMs: number;
  /** How long before the AFK action (forfeit, or an automatic move when maxAutoMoves > 0), ms. */
  afkTimeoutMs: number;
  /**
   * Automatic moves played for a player who ran out the AFK timeout, in a row, before they forfeit.
   * 0 = no automatic move: the AFK timeout forfeits at once (today's behaviour).
   */
  maxAutoMoves: number;
  /**
   * Draw by threefold repetition (the third time the same position, with the same side to move and rights, has occurred). Default true since
   * 0.2.0 (28 Dec 2026, owner's decision); false = never, which is how chess was served before: the server rebuilt the game from the FEN
   * each move, so repetition could not be seen. Needs the earlier moves: see `tryMove`'s `earlier`.
   */
  repetition: boolean;
}

export type MoveInput = string | { from: string; to: string; promotion?: string };

/** The move chess.js reports, plus the SAN the package keeps in its move list. */
export interface ChessMove {
  from: string;
  to: string;
  san: string;
  piece: string;
  color: 'w' | 'b';
  flags: string;
  captured?: string;
  promotion?: string;
  lan: string;
  before: string;
  after: string;
}

export type EndReason =
  | 'checkmate' | 'stalemate' | 'draw' | 'game over'
  | 'timeout' | 'resignation' | 'draw by agreement' | 'afk_timeout' | 'disconnect';

/** `winner: null` is a draw. */
export interface ChessResult { winner: Color | null; reason: EndReason }

export type Clocks = { white: number; black: number };

export type MoveRejection = 'invalid_move' | 'bad_fen' | 'game_over';

export type MoveOutcome =
  | {
    ok: true;
    move: ChessMove;
    fen: string;
    /** The moves so far, SAN, from the opening (only when the caller passed the earlier moves). */
    moves: string[];
    isCheck: boolean; isCheckmate: boolean; isStalemate: boolean; isDraw: boolean;
    /** Set when this move ended the game on the board (checkmate, stalemate, draw). Clock and AFK endings are not decided here. */
    result: ChessResult | null;
  }
  | { ok: false; reason: MoveRejection };
