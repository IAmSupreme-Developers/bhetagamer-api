import { useKatikHostedSocket } from './useKatikHostedSocket';
import { useCallback, useEffect, useRef, useState } from 'react';
import useUserStore from '../store/useUserStore';
import { useGameStore } from '../store/useGameStore';
import { useAfkCountdown } from './useAfkCountdown';

export type LudoColor = 'red' | 'blue' | 'yellow' | 'green';

export interface LudoToken {
  id: string;
  color: LudoColor;
  index: number;
  position: number; // -1 base, 0-51 ring, 52-56 home stretch, 57 finished
  finished: boolean;
}

export interface LudoPlayerState {
  id: string;
  color: LudoColor;
  tokens: LudoToken[];
  rank?: number;
}

export interface LudoGameState {
  players: LudoPlayerState[];
  currentTurn: number;
  dice: number | null;
  rolled: boolean;
  consecutiveSixes: number;
  movableTokens: string[];
  gameOver: boolean;
  winners: string[];
}

export interface LudoRules {
  tokensPerPlayer: number;
  boardSize: number;
  homeStraightLen: number;
  safeSquares: number[];
  [key: string]: any;
}

interface RoomPlayer {
  id: string;
  color: LudoColor;
  username?: string;
}

/**
 * Real-time Ludo client, built directly against beta-gamer's own
 * documented contract (src/lib/games/ludo/LUDO_TENANT_INTEGRATION.md
 * in the beta-gamer repo) — the server only ever sends numeric token
 * `position`s (see LudoBoard.tsx for how those get turned into screen
 * coordinates); this hook does no game-logic of its own, it just
 * mirrors whatever `state` the server last sent.
 */
export function useLudoGame(playerCount: number) {
  const { userData } = useUserStore();
  const selectedStake = useGameStore((s) => s.selectedStake);
  const clearGameSession = useGameStore((s) => s.clearGameSession);
  const { socket, playerId: rawPlayerId, status, error: connectError, leave } = useKatikHostedSocket(
    'ludo',
    userData.username,
    selectedStake,
    'XAF',
    { minGroups: playerCount, maxGroups: playerCount }
  );
  const myPlayerId = rawPlayerId ?? '';

  const [roomId, setRoomId] = useState<string | null>(null);
  const [myColor, setMyColor] = useState<LudoColor | null>(null);
  const [roomPlayers, setRoomPlayers] = useState<RoomPlayer[]>([]);
  const [gameState, setGameState] = useState<LudoGameState | null>(null);
  const [rules, setRules] = useState<LudoRules | null>(null);
  const [gameOver, setGameOver] = useState(false);
  const [gameResult, setGameResult] = useState<{ winner?: string; winners: string[]; reason: string } | null>(null);
  const { afkWarning, startAfkCountdown, clearAfkCountdown, stopAfkCountdown } = useAfkCountdown();
  const [lastCapture, setLastCapture] = useState<{ tokenId: string; at: number } | null>(null);

  const myIndex = gameState?.players.findIndex((p) => p.id === myPlayerId) ?? -1;
  const isMyTurn = myIndex !== -1 && gameState?.currentTurn === myIndex;
  const movableTokens = isMyTurn ? gameState?.movableTokens ?? [] : [];

  useEffect(() => {
    if (!socket) return;

    // Hosted mode needs no join-style emit — see useKatikHostedSocket.ts.

    socket.on('game:started', (d: { roomId: string; players: RoomPlayer[]; color: LudoColor; state: LudoGameState; rules: LudoRules }) => {
      console.log('Ludo game started:', d);
      clearAfkCountdown();
      setRoomId(d.roomId);
      setMyColor(d.color);
      setRoomPlayers(d.players || []);
      setGameState(d.state);
      setRules(d.rules);
      setGameOver(false);
      setGameResult(null);
    });

    // Sent after useKatikHostedSocket re-registers this socket following a dropped
    // connection. The server is the source of truth, and a roll or move made just before
    // the drop may never have reached us, so overwrite local state with its copy.
    socket.on('game:reconnected', (d: { roomId: string; players: RoomPlayer[]; color?: LudoColor; state?: LudoGameState; rules?: LudoRules }) => {
      clearAfkCountdown();
      setRoomId(d.roomId);
      if (d.color) setMyColor(d.color);
      setRoomPlayers(d.players || []);
      if (d.state) setGameState(d.state);
      if (d.rules) setRules(d.rules);
    });

    // ludo:phase is purely cosmetic sequencing hints (roll_prompt,
    // roll_animation, show_number, choose_pawn, pawn_animate) — the
    // real state changes always arrive via ludo:rolled/ludo:moved
    // below, so nothing to do here beyond what those already cover.

    socket.on('ludo:rolled', (d: { playerId: string; dice: number | null; state: LudoGameState }) => {
      console.log('Ludo rolled:', d);
      clearAfkCountdown();
      setGameState(d.state);
    });

    socket.on('ludo:moved', (d: { playerId: string; tokenId: string; state: LudoGameState; hasCapture: boolean }) => {
      console.log('Ludo moved:', d);
      clearAfkCountdown();
      setGameState(d.state);
      if (d.hasCapture) setLastCapture({ tokenId: d.tokenId, at: Date.now() });
    });

    socket.on('ludo:afk_warning', (d: { playerId: string; secondsRemaining: number; expiresAt: number }) => {
      startAfkCountdown(d);
    });

    socket.on('ludo:player_forfeited', (d: { playerId: string; reason: string }) => {
      console.log('Ludo player forfeited:', d);
    });

    socket.on('game:over', (d: { winner?: string; winners: string[]; reason: string }) => {
      // Settlement happens server-side (katika-server's own webhook
      // handler settles the bet the instant beta-gamer's game.ended
      // event arrives) — the client only renders the result.
      console.log('Ludo game over:', d);
      clearAfkCountdown();
      setGameResult(d);
      setTimeout(() => setGameOver(true), 400);
    });

    socket.on('error', (d: { message: string; code?: string }) => {
      console.warn('Ludo error:', d.message);
    });

    return () => {
      stopAfkCountdown();
      socket.off('game:started');
      socket.off('game:reconnected');
      socket.off('ludo:rolled');
      socket.off('ludo:moved');
      socket.off('ludo:afk_warning');
      socket.off('ludo:player_forfeited');
      socket.off('game:over');
      socket.off('error');
    };
  }, [socket, myPlayerId]);

  const rollDice = useCallback(() => {
    if (!socket || !roomId || !myPlayerId || gameOver || !isMyTurn || gameState?.rolled) return;
    socket.emit('ludo:roll', { roomId, playerId: myPlayerId });
  }, [socket, roomId, myPlayerId, gameOver, isMyTurn, gameState?.rolled]);

  const moveToken = useCallback((tokenId: string) => {
    if (!socket || !roomId || !myPlayerId || gameOver || !isMyTurn) return;
    if (!movableTokens.includes(tokenId)) return;
    socket.emit('ludo:move', { roomId, playerId: myPlayerId, tokenId });
  }, [socket, roomId, myPlayerId, gameOver, isMyTurn, movableTokens]);

  return {
    socket,
    roomId,
    myPlayerId,
    myColor,
    roomPlayers,
    gameState,
    rules,
    gameOver,
    gameResult,
    afkWarning,
    lastCapture,
    isMyTurn,
    movableTokens,
    rollDice,
    moveToken,
    connectStatus: status,
    connectError,
    leaveMatchmaking: leave,
    resetGame: () => {
      clearAfkCountdown();
      setGameOver(false);
      setGameResult(null);
      setGameState(null);
      setRoomId(null);
      setMyColor(null);
      setRoomPlayers([]);
      clearGameSession();
    },
  };
}
