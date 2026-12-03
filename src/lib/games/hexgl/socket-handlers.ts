/**
 * HexGL multiplayer socket handler.
 * Events:
 *   hexgl:join        — player joins a race room
 *   hexgl:position    — broadcast ship position/rotation/speed (20Hz)
 *   hexgl:lap         — player completed a lap
 *   hexgl:finish      — player finished the race
 *   hexgl:leave       — player left
 */
import { Server as SocketIOServer, Socket, Namespace } from 'socket.io';
import { v4 as uuidv4 } from 'uuid';

interface RacePlayer {
  id:       string;
  name:     string;
  socketId: string;
  lap:      number;
  finished: boolean;
  finishTime: number | null;
}

interface RaceRoom {
  id:      string;
  track:   string;
  players: Map<string, RacePlayer>;
  started: boolean;
  startTime: number | null;
  maxPlayers: number;
}

const rooms = new Map<string, RaceRoom>();

function getOrCreateRoom(track: string): RaceRoom {
  // Find a waiting room for this track
  for (const room of rooms.values()) {
    if (room.track === track && !room.started && room.players.size < room.maxPlayers) {
      return room;
    }
  }
  const room: RaceRoom = {
    id: uuidv4(), track, players: new Map(),
    started: false, startTime: null, maxPlayers: 8,
  };
  rooms.set(room.id, room);
  return room;
}

export function initializeHexGLHandlers(io: SocketIOServer) {
  const ns = io.of('/hexgl');
  ns.on('connection', (socket: Socket) => {
    registerHexGLHandlers(ns, socket);
  });
}

function registerHexGLHandlers(ns: Namespace, socket: Socket) {
  let currentRoomId: string | null = null;
  let currentPlayerId: string | null = null;

  socket.on('hexgl:join', (data: { name: string; track?: string }) => {
    const track = data.track ?? 'Cityscape';
    const room  = getOrCreateRoom(track);
    const playerId = uuidv4();

    const player: RacePlayer = {
      id: playerId, name: data.name, socketId: socket.id,
      lap: 0, finished: false, finishTime: null,
    };

    room.players.set(playerId, player);
    currentRoomId   = room.id;
    currentPlayerId = playerId;

    socket.join(room.id);

    // Send room state to joining player
    socket.emit('hexgl:joined', {
      roomId:   room.id,
      playerId,
      players:  Array.from(room.players.values()).map(p => ({ id: p.id, name: p.name })),
    });

    // Notify others
    socket.to(room.id).emit('hexgl:player_joined', { id: playerId, name: data.name });

    console.log(`[hexgl] ${data.name} joined room ${room.id} (${room.players.size} players)`);

    // Auto-start after 2+ players with 5s countdown
    if (room.players.size >= 2 && !room.started) {
      room.started   = true;
      room.startTime = Date.now() + 5000;
      ns.to(room.id).emit('hexgl:countdown', { startsAt: room.startTime });
      console.log(`[hexgl] race starting in room ${room.id}`);
    }
  });

  // Position broadcast — relay to all others in room at full rate
  socket.on('hexgl:position', (data: {
    x: number; y: number; z: number;
    qx: number; qy: number; qz: number; qw: number;
    speed: number;
  }) => {
    if (!currentRoomId || !currentPlayerId) return;
    socket.to(currentRoomId).emit('hexgl:position', { playerId: currentPlayerId, ...data });
  });

  socket.on('hexgl:lap', (data: { lap: number; time: number }) => {
    if (!currentRoomId || !currentPlayerId) return;
    const room = rooms.get(currentRoomId);
    const player = room?.players.get(currentPlayerId);
    if (player) player.lap = data.lap;
    ns.to(currentRoomId).emit('hexgl:lap', { playerId: currentPlayerId, ...data });
    console.log(`[hexgl] ${currentPlayerId} lap ${data.lap} in ${data.time}ms`);
  });

  socket.on('hexgl:finish', (data: { time: number; lapTimes: number[] }) => {
    if (!currentRoomId || !currentPlayerId) return;
    const room = rooms.get(currentRoomId);
    const player = room?.players.get(currentPlayerId);
    if (player) { player.finished = true; player.finishTime = data.time; }
    ns.to(currentRoomId).emit('hexgl:finish', { playerId: currentPlayerId, ...data });
    console.log(`[hexgl] ${currentPlayerId} finished in ${data.time}ms`);
  });

  socket.on('disconnect', () => {
    if (!currentRoomId || !currentPlayerId) return;
    const room = rooms.get(currentRoomId);
    if (room) {
      room.players.delete(currentPlayerId);
      socket.to(currentRoomId).emit('hexgl:player_left', { playerId: currentPlayerId });
      if (room.players.size === 0) rooms.delete(currentRoomId);
    }
  });
}
