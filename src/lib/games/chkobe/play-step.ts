/**
 * The server's step for one Chkobe play, in the order that matters, with no sockets in it so it can be tested.
 *
 *   1. Refuse a play that is not allowed (not your turn, a card that does not fit, ...) BEFORE anything is charged.
 *   2. Charge a "forgot to call Check!" penalty card owed from an earlier play, then play the card.
 *   3. Settle the Check! rule for THIS play (called, or a penalty now owed) and only then save the room.
 *
 * Step 3 has to come before the save. GameStateManager.updateGameState() builds a NEW object for the room's data
 * ({ ...room.gameData, ...gd }), so anything set on `gd` after that call is set on an object the room no longer holds
 * and is silently lost. Setting the "penalty owed" flag after the save, as this handler used to, meant the penalty
 * was never charged.
 */
import type { ChkobeEngine, ChkobeGameState, Suit } from './ChkobeEngine';
import { CHKOBE_RULES } from './rules';
import { logAction } from './record';
import type { MatchLog } from './record';

/** The parts of the room's game data this step reads and writes. */
export interface PlayRoomData extends MatchLog {
  engine: ChkobeEngine;
  gameState: ChkobeGameState;
  /** The player who played their second-to-last card without calling Check!, and owes a penalty card at their next play. */
  pendingCheckPenalty: string | null;
}

/** The two GameStateManager calls this step makes (a real manager fits). */
export interface RoomSaver {
  updateGameState(roomId: string, gameData: any, moveData?: unknown): void;
  setTurn(roomId: string, seat: number): void;
}

export interface PlayRequest {
  playerId: string;
  cardId: string;
  declaredSuit?: Suit;
  declareCheck?: boolean;
}

export type PlayStep =
  | { ok: false; error: string }
  /** What happened besides the play itself, for the handler to announce to the table. */
  | { ok: true; penaltyCharged: boolean; checkDeclared: boolean };

export function playStep(
  saver: RoomSaver,
  roomId: string,
  gd: PlayRoomData,
  play: PlayRequest,
  checkRequired: boolean = CHKOBE_RULES.checkRequired,
): PlayStep {
  // 1. A refused play costs nothing.
  const refusal = gd.engine.validatePlay(play.playerId, play.cardId);
  if (refusal) return { ok: false, error: refusal };

  // 2. A penalty owed from an earlier play is charged now, before this card is played.
  let penaltyCharged = false;
  if (gd.pendingCheckPenalty === play.playerId) {
    const pileBefore = gd.engine.getState().discardPile.length;
    const drawn = gd.engine.applyCheckPenalty(play.playerId);
    const after = gd.engine.getState();
    logAction(gd, { type: 'penalty', playerId: play.playerId, count: drawn.length, reshuffled: after.discardPile.length < pileBefore, deckCount: after.deck.length }, drawn);
    gd.pendingCheckPenalty = null;
    penaltyCharged = true;
  }

  const player = gd.engine.getState().players.find(p => p.id === play.playerId);
  const wasSecondToLast = player?.hand.length === 2;
  const card = player?.hand.find(c => c.id === play.cardId);

  const err = gd.engine.playCard(play.playerId, play.cardId, play.declaredSuit);
  if (err) return { ok: false, error: err }; // not reachable after validatePlay(); kept as a guard
  if (card) logAction(gd, { type: 'play', playerId: play.playerId, card: { ...card }, ...(play.declaredSuit ? { declaredSuit: play.declaredSuit } : {}) });

  gd.gameState = gd.engine.getState();

  // 3. The Check! rule for this play, before the save (see the note at the top of this file).
  //    "Second to last" is judged after any penalty card was drawn, i.e. "this play leaves you with one card". A play
  //    that just paid a penalty does not create another one: a player who owed a penalty holding a single card draws,
  //    plays, and is left with one card again, and without this they would owe again after every play and could never
  //    win (a page cannot offer Check! to a player who is holding one card). Calling Check! on that play still counts.
  let checkDeclared = false;
  if (wasSecondToLast && checkRequired) {
    if (play.declareCheck) {
      if (gd.engine.declareCheck(play.playerId) === null) logAction(gd, { type: 'check', playerId: play.playerId });
      checkDeclared = true;
    } else if (!penaltyCharged) {
      gd.pendingCheckPenalty = play.playerId;
    }
  }

  saver.updateGameState(roomId, gd, { type: 'play', cardId: play.cardId, playerId: play.playerId });
  // 🐛 room.currentTurn otherwise never moves off its initial 0 for this game, and afk-timers.ts picks its target via
  // room.players[room.currentTurn], so without this every AFK timer past the first turn would watch whoever is in seat 0.
  saver.setTurn(roomId, gd.gameState.currentTurn);

  return { ok: true, penaltyCharged, checkDeclared };
}
