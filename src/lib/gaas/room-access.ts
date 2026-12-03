import { getSessionById } from './service';
import type { GameType } from './types';
import { gameStateManager, type GameRoom } from '../game-engine-multi/GameStateManager';

/**
 * Games whose namespace registers game:spectate (the shared handler in games/shared/multi/socket-base.ts, or chess's call to
 * it). Pool, fight-arena, hexgl and the rest have no spectate handler at all. Used by both the room listing and the
 * spectator-token route, so a room is never listed that cannot be watched.
 */
export const SPECTATABLE_GAMES = new Set<string>(['chess', 'checkers', 'connect4', 'tictactoe', 'chkobe', 'ludo', 'archery']);

/**
 * The tenant that owns a room, or null when it has none (a training or unhosted room belongs to nobody). A room created from a
 * hosted session carries its tenant; otherwise it is read from the session the room was created under.
 */
export async function tenantOfRoom(room: GameRoom): Promise<string | null> {
  if (room.tenantId) return room.tenantId;
  const sessionId = room.gameData?.sessionId as string | undefined;
  if (!sessionId) return null;
  const session = await getSessionById(sessionId, room.gameType as GameType);
  return session?.tenantId ?? null;
}

/** Most rooms looked at in one listing (each may need a session look-up). */
const MAX_ROOMS_CHECKED = 500;

/**
 * The live, watchable matches that belong to ONE tenant. A room of another tenant is never returned, however it is asked for:
 * room ids and player names are private to the tenant that ran the match.
 */
export async function spectatableRoomsOf(tenantId: string, game?: string | null): Promise<GameRoom[]> {
  if (game && !SPECTATABLE_GAMES.has(game)) return [];
  const live = gameStateManager.getActiveRooms(game ?? undefined)
    .filter(r => SPECTATABLE_GAMES.has(r.gameType) && r.state === 'playing' && r.players.length === 2 && !r.players.some(p => p.isBot))
    .slice(0, MAX_ROOMS_CHECKED);
  const owners = await Promise.all(live.map(r => tenantOfRoom(r).catch(() => null)));
  return live.filter((_room, i) => owners[i] === tenantId);
}
