/**
 * group-utils.ts
 *
 * Shared utilities for wiring the GroupMatchmaker's nested group structure
 * into GameStateManager rooms and individual Player objects.
 *
 * Usage in onMatchFound (inside each game's socket-handlers.ts):
 *
 *   const matchmaker = new GroupMatchmaker(
 *     (_game, matchGroups, _config) => {
 *       const { players, sockets, groups } = buildMatchPayload(matchGroups, ns);
 *       startGame({ players, sockets, groups, afkTimeoutEnabled: true });
 *     },
 *     ns,
 *   );
 *
 * Usage in startGame (inside each game's socket-handlers.ts):
 *
 *   const startGame = ({ players, sockets, sessionId, afkTimeoutEnabled, groups }: StartGameOptions) => {
 *     const room = multiGameStateManager.createRoom(GAME, players.length, players[0]);
 *     for (let i = 1; i < players.length; i++) multiGameStateManager.addPlayerToRoom(room.id, players[i]);
 *
 *     // Wire the nested group structure into the room
 *     const resolvedGroups = groups ?? groupsFromPlayers(players);
 *     multiGameStateManager.setGroups(room.id, resolvedGroups);
 *
 *     // Pass resolvedGroups to your game engine
 *     const engine = new MyEngine(players.map(p => p.id), resolvedGroups);
 *     ...
 *   };
 */

import { Namespace, Socket } from 'socket.io';
import { MatchGroup } from '../../../gaas/types';
import { Player } from '../../../game-engine-multi/GameStateManager';
import { requireSession } from '../../../socket/session-auth';

export interface MatchPayload {
  players: Player[];
  sockets: (Socket | null)[];
  /** Canonical nested group structure: Array<Array<playerId>> */
  groups: string[][];
}

/**
 * Converts the flat MatchGroup[] from GroupMatchmaker.onMatchFound into:
 *   - players: Player[] with groupId stamped on each player
 *   - sockets: corresponding socket references from the namespace
 *   - groups: string[][] — the canonical nested structure for setGroups
 *
 * This is the single place where MatchGroup[] → string[][] conversion lives.
 */
export function buildMatchPayload(matchGroups: MatchGroup[], ns: Namespace): MatchPayload {
  const players: Player[] = [];
  const sockets: (Socket | null)[] = [];
  // groups[i] = array of playerIds on side i
  const groups: string[][] = matchGroups.map((g, groupIndex) => {
    const groupLabel = `g_${groupIndex}`;
    return g.players.map(mp => {
      const s = mp.socketId ? ns.sockets.get(mp.socketId) ?? null : null;
      players.push({
        id:       mp.playerId,
        socketId: mp.socketId,
        username: mp.username,
        // The rating the tenant sent for this player (it rode in their token); 1200, the usual start, when none came.
        elo:      (s ? requireSession(s)?.rating : undefined) ?? 1200,
        groupId:  groupLabel,
      });
      sockets.push(s);
      return mp.playerId;
    });
  });

  return { players, sockets, groups };
}

/**
 * Fallback: derive groups from Player.groupId stamps when no explicit groups
 * were passed (e.g. private room, bot match, or legacy call-site).
 *
 * Players with the same groupId are on the same team.
 * Players without a groupId each form their own solo group.
 *
 * Returns Array<Array<playerId>>.
 */
export function groupsFromPlayers(players: Player[]): string[][] {
  const map = new Map<string, string[]>();
  for (const p of players) {
    const key = p.groupId ?? p.id;   // ungrouped players get their own solo group
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(p.id);
  }
  return [...map.values()];
}
