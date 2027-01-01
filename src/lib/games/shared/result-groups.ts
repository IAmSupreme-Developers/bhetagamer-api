import type { GameResultGroup } from '../../gaas/types';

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
