import { gameStateManager } from '@/lib/game-engine-multi/GameStateManager';
import { endSession, getSessionById } from '../../gaas/service';
import { dispatchWebhook } from '../../gaas/events';
import { persistGameRecord } from '../../game-engine-multi/utils/persistGameRecord';
import type { GameType, BotGameType, GameResult, GameResultGroup } from '../../gaas/types';

/** The parts of a room a game's webhook record is built from. */
export interface RecordRoom {
  moveHistory: unknown[];
  gameData: Record<string, unknown>;
}

/**
 * What a game adds to its `game.ended` webhook so the tenant can keep the match (the server keeps nothing): the moves,
 * the final state, anything the game decides. This file does not know what a record looks like. Each game defines its
 * own (tictactoe: TttMatchRecord in its package) and registers a builder for it from its own socket handler; the
 * builder's result is spread into the webhook as it is. A game that registers nothing adds nothing.
 */
export type WebhookRecordBuilder = (room: RecordRoom) => Record<string, unknown>;
const recordBuilders = new Map<string, WebhookRecordBuilder>();

export function registerWebhookRecord(game: string, build: WebhookRecordBuilder): void {
  recordBuilders.set(game, build);
}

/** The fields to add to a game's `game.ended` webhook, or undefined when it adds none (or the builder failed). */
export function recordForWebhook(game: string, room: RecordRoom | undefined): Record<string, unknown> | undefined {
  const build = recordBuilders.get(game);
  if (!build || !room) return undefined;
  try {
    return build(room);
  } catch (err) {
    // A broken record must never stop the match from being reported to the tenant.
    console.error(`[${game}] building the webhook record failed:`, err);
    return undefined;
  }
}

/**
 * The result groups of a finished match, for ANY game and ANY shape of table: one group per SIDE. A side is the players who share a `groupId` (a
 * team); a player with no group mate is a side of one. So 1v1, 1v1v1v1, 2v2 and 2v2v2v2 are all reported the same way, and nothing here knows
 * about a game.
 *
 *  - a side's `id` is the player's own id when the side is one player (as it always was) and the side's `groupId` when it is a team;
 *  - `won` is true for the side the `winner` belongs to: a team wins or loses as a whole, so the winner's teammates are `won` too;
 *  - `place` (a game that decides several places passes who took them, first place first): a side's place is the order in which sides first
 *    appear in that list, from 1. A team whose members are listed one after the other takes ONE place, not one each. A player who took a place and
 *    has since left the room still uses up their place, so the ones after them do not move up.
 */
export function resultGroups(
  players: ReadonlyArray<{ id: string; username: string; groupId?: string }>,
  winner: string | undefined,
  places?: ReadonlyArray<string>,
): GameResultGroup[] {
  const sideKeyOf = new Map<string, string>(); // player id -> side key
  const sides = new Map<string, Array<{ id: string; username: string; groupId?: string }>>(); // side key -> its players, in seating order
  for (const p of players) {
    const key = p.groupId ?? p.id;
    sideKeyOf.set(p.id, key);
    const members = sides.get(key);
    if (members) members.push(p);
    else sides.set(key, [p]);
  }

  const placeOfSide = new Map<string, number>();
  let next = 1;
  for (const id of places ?? []) {
    const key = sideKeyOf.get(id) ?? `gone:${id}`; // someone who left still held their place
    if (!placeOfSide.has(key)) placeOfSide.set(key, next++);
  }

  const out: GameResultGroup[] = [];
  for (const [key, members] of sides) {
    const group: GameResultGroup = {
      id: members.length === 1 ? members[0]!.id : key,
      players: members.map((m) => ({ id: m.id, displayName: m.username })),
      won: winner ? members.some((m) => m.id === winner) : false,
    };
    const place = placeOfSide.get(key);
    if (place !== undefined) group.place = place;
    out.push(group);
  }
  return out;
}

export function markSessionEnded(
  roomId: string,
  game: string,
  winner: string | undefined,
  reason: string,
  extra?: Record<string, unknown>,
  places?: ReadonlyArray<string>,
): void {
  const room = gameStateManager.getRoom(roomId);
  const sessionId = room?.gameData?.sessionId;
  if (!sessionId) return;

  // Every participant's session, not just the one picked for gameData.
  // sessionId — needed for a hosted match, where each player mints their
  // OWN independent session (see room-factory.ts's match.started dispatch
  // for the full explanation). Falls back to just [sessionId] for older
  // rooms that started before playerSessionIds existed.
  const playerSessionIds = room?.gameData?.playerSessionIds as Record<string, string> | undefined;
  const sessionIds = playerSessionIds ? Object.values(playerSessionIds) : [sessionId];

  const record = recordForWebhook(game, room);

  const duration = room ? Math.floor((Date.now() - room.createdAt) / 1000) : 0;

  const groups = resultGroups(room?.players ?? [], winner, places);

  const result: GameResult = {
    winnerGroupId: groups.find((g) => g.won)?.id ?? winner ?? undefined,
    reason: reason as GameResult['reason'],
    duration,
    groups,
    finalState: extra as Record<string, unknown> | undefined,
    winner: winner ?? null,
  };

  endSession(sessionId, game as GameType, result)
    .then(() => dispatchWebhook({ sessionId: sessionId!, game: game as GameType, event: 'game.ended', extra: { matchId: roomId, sessionIds, result, ...(record ?? {}) } }))
    .then(() => getSessionById(sessionId, game as GameType))
    .then((session) => {
      if (!session || !room) return;
      persistGameRecord({
        tenantId: session.tenantId,
        game: game as BotGameType,
        sessionId,
        players: room.players.map(p => ({ id: p.id, displayName: p.username })),
        moves: room.moveHistory ?? [],
        result,
      });
    })
    .catch((err) => console.error(`[${game}] markSessionEnded failed:`, err));
}
