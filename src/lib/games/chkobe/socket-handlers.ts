import { Server as SocketIOServer, Socket } from 'socket.io';
import { attachSessionAuth, requireSession, requireOwnPlayerId } from '@/lib/socket/session-auth';
import { v4 as uuidv4 } from 'uuid';
import { gameStateManager, registerDisconnectForfeitHook, Player, BaseGameData, registerGameDataRevive } from '@/lib/game-engine-multi/GameStateManager';
import { GroupMatchmaker } from '@/lib/game-engine-multi/GroupMatchmakerV2';
import { buildMatchPayload, groupsFromPlayers } from '../shared/multi/group-utils';
import { createGameRoom } from '../shared/multi/room-factory';
import { registerBaseHandlers, ownsSeat } from '../shared/multi/socket-base';
import { publicPlayers } from '../shared/multi/seat-guards';
import { startAfkTimer, clearAfkTimer } from '../shared/multi/afk-timers';
import { safeMarkSessionEnded } from '../shared/lifecycle';
import { getMatchConfig } from '../shared/game-configs';
import socketEventbus from '@/lib/socket/eventbus';
import type { HostedSubmitGroupPayload, HostedStartMatchPayload, HostedGetPoolPayload, HostedCreateTicketPayload, HostedAddPlayerPayload, HostedPromoteTicketPayload } from '@/lib/socket/eventbus';
import type { GameType, MatchGroup, MatchStartInfo } from '../../gaas/types';
import { registerWebhookRecord } from '../shared/session';
import { registerAbortHook } from '../shared/abort';
import { ChkobeEngine, ChkobeGameState, Suit } from './ChkobeEngine';
import { CHKOBE_RULES } from './rules';
import { finishingPlaces, resolvePlacesPaid } from './places';
import { resolveHandSize } from './hand';
import { playStep } from './play-step';
import { autoCardId, autoSuit, resolveChkobeAfk } from './afk';
import { hiddenOf, logAction, matchRecordOf, setupOf } from './record';
import type { MatchLog } from './record';
import { RULES_VERSION, dealPlan } from '@beta-gamer/chkobe';
import type { BotBiasMap } from '../shared/bot-bias';

const GAME: GameType = 'chkobe';
const AFK_WARN_EVENT = 'chkobe:afk_warning';
const AFK_MS = 120_000;
const AFK_WARN_MS = 90_000;
const DEFAULT_ELO = 1200;

/** The AFK limits for a room: the first connected player's session that carries a value wins, the same rule the other games use. */
function resolveRoomChkobeAfk(sockets: (Socket | null | undefined)[]) {
  let gameRules: unknown;
  let shared: { timeoutMs?: unknown; warnMs?: unknown } | undefined;
  for (const s of sockets) {
    if (!s) continue;
    const session = requireSession(s);
    if (gameRules === undefined && session?.gameRules) gameRules = session.gameRules;
    if (!shared && session?.afkConfig) shared = session.afkConfig;
  }
  return resolveChkobeAfk(gameRules, shared, { timeoutSeconds: AFK_MS / 1000, warnSeconds: (AFK_MS - AFK_WARN_MS) / 1000 });
}

/** The rules this room plays by: the shipped ones, plus the places the tenant asked to decide (first connected player's session that carries a value wins). */
function resolveRoomRules(sockets: (Socket | null | undefined)[], sideCount: number) {
  let gameRules: unknown;
  for (const s of sockets) {
    if (!s) continue;
    const session = requireSession(s);
    if (gameRules === undefined && session?.gameRules) gameRules = session.gameRules;
  }
  const placesPaid = resolvePlacesPaid(gameRules, sideCount);
  const initialHandSize = resolveHandSize(gameRules);
  if (placesPaid === undefined && initialHandSize === undefined) return CHKOBE_RULES;
  return { ...CHKOBE_RULES, ...(placesPaid === undefined ? {} : { placesPaid }), ...(initialHandSize === undefined ? {} : { initialHandSize }) };
}

interface ChkobeGameData extends BaseGameData, MatchLog {
  engine: ChkobeEngine;
  gameState: ChkobeGameState;
  sessionId?: string;
  afkTimeoutEnabled: boolean;
  // track who played second-to-last card without declaring check
  pendingCheckPenalty: string | null;
  /** This match's AFK limits (seconds; the warning comes with `afkWarnSeconds` left). Rooms saved before this existed use the fixed 120 s / 30 s. */
  afkTimeoutSeconds?: number;
  afkWarnSeconds?: number;
  /** Automatic plays the server may make for a player who sits out the AFK timeout, in a row, before they are removed (0 = none). */
  maxAutoMoves?: number;
  /** Automatic plays made for each player in a row; a play of their own resets it. */
  autoMoves?: Record<string, number>;
  /** Resolved once per room by resolveBotBias — see ludo/socket-handlers.ts's identical field for why it's persisted here rather than re-derived from sockets. */
  botBias: BotBiasMap;
}

// Rebuilds a live ChkobeEngine after a Redis rehydrate — see the
// "Rehydration revive registry" section in GameStateManager.ts for why
// this exists and why it's registered here at module scope, not inside
// initializeChkobeHandlers (must run before rehydrateGameState(), and
// server.ts imports this module before calling that).
//
// Uses gd.gameState (the already-synced plain mirror this file keeps up
// to date after every mutation — see the `freshGd.gameState =
// freshGd.engine.getState()` calls below) rather than reaching into the
// dead engine's own internal `state` field. Same data either way, but
// gameState is the field this file's own logic already treats as the
// source of truth.
registerGameDataRevive(GAME, (gameData, room) => {
  const gd = gameData as ChkobeGameData;
  const dead: any = gd.engine;
  if (!dead || typeof dead.getState === 'function') return;
  // botBias comes from gd itself (persisted at startGame time) — sockets
  // aren't necessarily connected yet at rehydrate time.
  const engine = new ChkobeEngine(dead.rules, room.players.map(p => p.id), dead.groups, gd.botBias);
  engine.loadState(gd.gameState);
  gd.engine = engine;
});

function generateRoomCode(): string {
  return Math.random().toString(36).substring(2, 8).toUpperCase();
}

/**
 * Per-player bot difficulty/elo for this room, straight from each socket's
 * own verified session (see session-auth.ts's botSecret check) — mirrors
 * ludo/socket-handlers.ts's identical helper. {} when no bot is present,
 * meaning every voluntary draw stays a plain top-of-deck pop.
 */
function resolveBotBias(sockets: (Socket | null | undefined)[]): BotBiasMap {
  const bias: BotBiasMap = {};
  for (const s of sockets) {
    if (!s) continue;
    const session = requireSession(s);
    if (session?.isBot) bias[session.playerId] = { difficulty: session.difficulty, elo: session.elo };
  }
  return bias;
}

export const initializeChkobeHandlers = (io: SocketIOServer) => {
  const ns = io.of(`/${GAME}`);
  attachSessionAuth(ns); // reject handshake before any game:* event can fire

  // What the tenant is sent when a match ends: every public action in order, the setup, the public table at the end and the rules
  // version. Never a hand or the deck (those stay in ChkobeEngine).
  registerWebhookRecord(GAME, (room) => matchRecordOf(room.gameData as unknown as ChkobeGameData));

  const emitGameOver = (roomId: string, winner: string | undefined, reason: string) => {
    clearAfkTimer(roomId);
    gameStateManager.endGame(roomId, winner);
    const room = gameStateManager.getRoom(roomId);
    const gd = room?.gameData as ChkobeGameData | undefined;
    ns.to(roomId).emit('game:over', {
      winner,
      winners: gd?.gameState.winners ?? [],
      reason,
    });
    safeMarkSessionEnded(roomId, GAME, winner, reason, undefined, finishingPlaces(winner, gd?.gameState.winners));
  };

  // A player who disconnects gets 60s to come back (the room is paused meanwhile). If they don't, GameStateManager ends
  // the game and reports the result to the tenant itself (settling any stake) — but it has no way to reach a live socket.
  // This is the piece that was missing everywhere except pool: telling the surviving player(s) their opponent is gone, so
  // they (or a bot in their seat) aren't left sitting on a room that GameStateManager deletes five seconds later. Deliberately
  // NOT calling emitGameOver/endGame/safeMarkSessionEnded here — GameStateManager already did all three before this fires;
  // this only clears the timer and broadcasts.
  registerDisconnectForfeitHook(GAME, (roomId, winner) => {
    clearAfkTimer(roomId);
    // A single-winner array, not the full engine result: the engine's own win-check never ran for a forfeit, so
    // "winners" here is exactly what's known to be true (the survivor), not a guess at anything richer.
    ns.to(roomId).emit('game:over', { winner, winners: winner ? [winner] : [], reason: 'disconnect' });
  });

  // The tenant stopped this match (POST /v1/rooms/:roomId/abort). No winner. The players are told with `game:over`, which carries
  // `reason: 'cancelled'` plus the tenant's own text as `abortReason`; the tenant's `game.ended` webhook carries the same text in
  // result.finalState.
  registerAbortHook(GAME, (roomId, { reason }) => {
    clearAfkTimer(roomId);
    gameStateManager.endGame(roomId, undefined);
    ns.to(roomId).emit('game:over', { winner: undefined, winners: [], reason: 'cancelled', abortReason: reason });
    safeMarkSessionEnded(roomId, GAME, undefined, 'cancelled', { abortReason: reason, abortedBy: 'tenant' });
  });

  const afkCfg = (gd: ChkobeGameData) => gd.afkTimeoutSeconds
    ? { timeoutMs: gd.afkTimeoutSeconds * 1000, warnMs: (gd.afkTimeoutSeconds - (gd.afkWarnSeconds ?? 30)) * 1000 }
    : { timeoutMs: AFK_MS, warnMs: AFK_WARN_MS };

  /**
   * What the server plays for a player who sat out the AFK timeout while the match allows automatic plays: the first card the table accepts
   * (in id order), else a draw, both through exactly the same paths a player's own `chkobe:play` / `chkobe:draw` take. Returns false when it
   * could do neither, so the player is removed as they always were.
   */
  const autoAct = (roomId: string, playerId: string): boolean => {
    const room = gameStateManager.getRoom(roomId);
    const gd = room?.gameData as ChkobeGameData | undefined;
    if (!room || !gd) return false;
    const me = gd.engine.getState().players.find((p) => p.id === playerId);
    if (!me) return false;
    const cardId = autoCardId(me.hand, (id) => gd.engine.validatePlay(playerId, id) === null);
    if (cardId !== null && doPlay(roomId, playerId, { cardId, declaredSuit: autoSuit(me.hand) as Suit }, { auto: true }).ok) return true;
    return doDraw(roomId, playerId, { auto: true }).ok;
  };

  const onAfkForfeit = (roomId: string, loserId: string) => {
    const room = gameStateManager.getRoom(roomId);
    if (!room) return;

    // While the match allows automatic plays and this player has not used them all in a row, the server plays for them and the game goes on.
    const agd = room.gameData as ChkobeGameData;
    if ((agd.maxAutoMoves ?? 0) > 0 && (agd.autoMoves?.[loserId] ?? 0) < (agd.maxAutoMoves ?? 0) && autoAct(roomId, loserId)) return;

    // The match goes on while two or more groups (sides) are still in it; with one group left that group has won.
    if (gameStateManager.groupsRemaining(roomId, loserId) <= 1) {
      emitGameOver(roomId, room.players.filter(p => p.id !== loserId)[0]?.id, 'afk_timeout');
      return;
    }
    gameStateManager.handlePlayerQuit(loserId);
    dropSeatFromGame(roomId, loserId, 'afk_timeout');
  };

  /**
   * The GAME's half of a seat leaving the match (an inactivity forfeit, or a resignation): the room's half is
   * gameStateManager.handlePlayerQuit, done before this by the caller.
   *
   * 🐛 handlePlayerQuit only touches room-level bookkeeping (room.players/room.currentTurn) — ChkobeEngine keeps
   * its OWN internal players/currentTurn/pendingPickup that every play/draw actually reads from. Without also calling removePlayer
   * here, the engine keeps the player (and their hand) in rotation forever, so the next real player's moves get rejected as
   * "Not your turn" and they'd get wrongly AFK'd too. A resignation used to skip this step.
   */
  const dropSeatFromGame = (roomId: string, loserId: string, reason: 'afk_timeout' | 'resignation') => {
    const room = gameStateManager.getRoom(roomId);
    if (!room) return;
    const gd = room.gameData as ChkobeGameData;
    gd.engine.removePlayer(loserId);
    logAction(gd, { type: 'remove', playerId: loserId });
    gd.gameState = gd.engine.getState();
    gameStateManager.setTurn(roomId, gd.gameState.currentTurn);

    ns.to(roomId).emit('chkobe:player_forfeited', {
      playerId: loserId, reason, publicState: gd.engine.getPublicState(),
    });

    // Restart AFK timer for next player — nothing else will, since no
    // move event fired to trigger the usual restart.
    const freshRoom = gameStateManager.getRoom(roomId);
    if (freshRoom && freshRoom.state === 'playing' && gd.afkTimeoutEnabled) {
      startAfkTimer(roomId, ns, AFK_WARN_EVENT, onAfkForfeit, afkCfg(gd));
    }
  };

  /**
   * Play a card for `playerId`: everything the `chkobe:play` handler does after its socket checks (the whole play, in the order that matters:
   * see play-step.ts), so the AFK timer's automatic play goes through exactly the same path. Error strings are the ones this server has always sent.
   */
  const doPlay = (
    roomId: string, playerId: string, data: { cardId: string; declaredSuit?: Suit; declareCheck?: boolean }, opts: { auto?: boolean } = {},
  ): { ok: true } | { ok: false; error: string } => {
    const room = gameStateManager.getRoom(roomId);
    if (!room || room.state !== 'playing') return { ok: false, error: 'Game not in progress' };
    const gd = room.gameData as ChkobeGameData;

    // The count of automatic plays is set BEFORE the save playStep makes (updateGameState copies what it is given), and put back if the play is refused.
    const prevAuto = gd.autoMoves;
    gd.autoMoves = { ...(prevAuto ?? {}), [playerId]: opts.auto ? (prevAuto?.[playerId] ?? 0) + 1 : 0 };
    const step = playStep(gameStateManager, roomId, gd, { playerId, ...data });
    if (!step.ok) { gd.autoMoves = prevAuto; return { ok: false, error: step.error }; }
    if (step.penaltyCharged) ns.to(roomId).emit('chkobe:check_penalty', { playerId });
    if (step.checkDeclared) ns.to(roomId).emit('chkobe:check_declared', { playerId });

    const updated = gameStateManager.getRoom(roomId);
    ns.to(roomId).emit('chkobe:move', {
      playerId,
      cardId: data.cardId,
      publicState: gd.engine.getPublicState(),
      currentTurn: updated?.currentTurn,
      ...(opts.auto ? { auto: true } : {}),
    });

    // Send each player their updated hand privately. Looked up by
    // player ID, not by parallel array index — gd.gameState.players
    // (the engine's own array) and room.players can differ in length
    // once an AFK player has been removed from one but not aligned
    // 1:1 with the other, which previously sent hands to the wrong
    // sockets entirely.
    gd.gameState.players.forEach(p => {
      const roomPlayer = room.players.find(rp => rp.id === p.id);
      const s = roomPlayer ? ns.sockets.get(roomPlayer.socketId) : null;
      s?.emit('chkobe:hand_update', { hand: p.hand });
    });

    if (gd.gameState.gameOver) {
      emitGameOver(roomId, gd.gameState.winners[0], 'victory');
      return { ok: true };
    }

    clearAfkTimer(roomId);
    if (gd.afkTimeoutEnabled) {
      startAfkTimer(roomId, ns, AFK_WARN_EVENT, onAfkForfeit, afkCfg(gd));
    }
    return { ok: true };
  };

  /** Draw for `playerId`: everything the `chkobe:draw` handler does after its socket checks (shared with the AFK timer's automatic action). */
  const doDraw = (roomId: string, playerId: string, opts: { auto?: boolean } = {}): { ok: true } | { ok: false; error: string } => {
    const room = gameStateManager.getRoom(roomId);
    if (!room || room.state !== 'playing') return { ok: false, error: 'Game not in progress' };

    const gd = room.gameData as ChkobeGameData;
    const pileBefore = gd.engine.getState().discardPile.length;
    const result = gd.engine.drawCards(playerId);
    if (typeof result === 'string') return { ok: false, error: result };
    const afterDraw = gd.engine.getState();
    logAction(gd, { type: 'draw', playerId, count: result.drawn.length, reshuffled: afterDraw.discardPile.length < pileBefore, deckCount: afterDraw.deck.length }, result.drawn);

    gd.gameState = gd.engine.getState();
    gd.autoMoves = { ...(gd.autoMoves ?? {}), [playerId]: opts.auto ? (gd.autoMoves?.[playerId] ?? 0) + 1 : 0 };
    gameStateManager.updateGameState(roomId, gd, { type: 'draw', playerId });
    gameStateManager.setTurn(roomId, gd.gameState.currentTurn); // see chkobe:play for why

    const updated = gameStateManager.getRoom(roomId);
    ns.to(roomId).emit('chkobe:drew', {
      playerId,
      count: result.drawn.length,
      publicState: gd.engine.getPublicState(),
      currentTurn: updated?.currentTurn,
      ...(opts.auto ? { auto: true } : {}),
    });
    // Send drawn cards only to the drawing player
    const me = room.players.find((p) => p.id === playerId);
    (me ? ns.sockets.get(me.socketId) : null)?.emit('chkobe:hand_update', { hand: gd.gameState.players.find(p => p.id === playerId)?.hand });

    clearAfkTimer(roomId);
    if (gd.afkTimeoutEnabled) {
      startAfkTimer(roomId, ns, AFK_WARN_EVENT, onAfkForfeit, afkCfg(gd));
    }
    return { ok: true };
  };

  const startGame = ({ players, sockets, sessionId, afkTimeoutEnabled, groups, matchGroups, matchInfo }: {
    players: Player[]; sockets: (Socket | null)[]; sessionId?: string; afkTimeoutEnabled: boolean; groups?: string[][]; matchGroups?: MatchGroup[]; matchInfo?: MatchStartInfo;
  }) => {
    const resolvedGroups = groups ?? groupsFromPlayers(players);
    const botBias = resolveBotBias(sockets);
    // The AFK limits of THIS match: the tenant's gameRules / afkConfig, bounded, else the fixed numbers (120 s, warning at 90 s).
    const afk = resolveRoomChkobeAfk(sockets);
    const rules = resolveRoomRules(sockets, resolvedGroups.length);
    // A table the deck cannot deal (too many players for one card each and a card to play over) does not start: nobody is left in a half-dealt match.
    let engine: ChkobeEngine;
    try {
      engine = new ChkobeEngine(rules, players.map(p => p.id), resolvedGroups, botBias);
    } catch (err) {
      console.error(`[${GAME}] this table cannot be started (${players.length} players):`, err instanceof Error ? err.message : err);
      for (const s of sockets) s?.emit('error', { message: 'This table cannot be dealt, so the match was not started', code: 'CANNOT_START' });
      return;
    }
    const gameState = engine.getState();

    const { room } = createGameRoom({
      game: GAME,
      players,
      sockets,
      groups: resolvedGroups,
      namespace: ns,
      sessionId,
      initialGameData: { engine, gameState, sessionId, afkTimeoutEnabled, pendingCheckPenalty: null, botBias, setup: setupOf(engine, resolvedGroups), actions: [], hidden: hiddenOf(engine), afkTimeoutSeconds: afk.timeoutSeconds, afkWarnSeconds: afk.warnSeconds, maxAutoMoves: afk.maxAutoMoves, autoMoves: {} },
      afk: afkTimeoutEnabled ? { event: AFK_WARN_EVENT, enabled: true, onForfeit: onAfkForfeit, config: { timeoutMs: afk.timeoutSeconds * 1000, warnMs: (afk.timeoutSeconds - afk.warnSeconds) * 1000 } } : undefined,
      matchGroups,
      matchInfo,
    });

    sockets.forEach((s, i) => {
      s?.emit('game:started', {
        roomId: room.id,
        players: publicPlayers(room.players),
        hand: gameState.players[i].hand,
        publicState: engine.getPublicState(players[i].id),
        rules: engine.getRules(), // the shipped rules, with the hand size this table was really dealt (7 up to 7 players; fewer at bigger tables)
        turnDirection: CHKOBE_RULES.turnDirection,
        // Additive: lets a client check its @beta-gamer/chkobe against the server's (old apps ignore it).
        rulesVersion: RULES_VERSION,
        // Additive: this match's AFK limits as the server enforces them.
        afkTimeoutSeconds: afk.timeoutSeconds,
        afkWarnSeconds: afk.warnSeconds,
        maxAutoMoves: afk.maxAutoMoves,
      });
    });
  };

  // ── Matchmaker ───────────────────────────────────────────────────────────
  // ✅ Upgraded from GroupMatchmaker to GroupMatchmakerV2 — the old class
  // has no ticket-lifecycle methods at all (createHostedTicket/
  // addPlayerToHostedTicket/promoteHostedTicket, confirmed absent by
  // direct grep before this change, not assumed) — required for the
  // hosted:*_request bridge below to have anything to call.
  const matchmaker = new GroupMatchmaker(
    (_game: string, matchGroups: MatchGroup[], _config: any, info?: MatchStartInfo) => {
      const { players, sockets, groups } = buildMatchPayload(matchGroups, ns);
      // 🐛 Real gap fixed here: the previous version never extracted
      // sessionId at all, so hosted chkobe matches never got session-
      // lifecycle tracking (activateSession/markSessionEnded silently
      // no-op on undefined sessionId — not a crash, just missing
      // bookkeeping). Matches checkers'/ludo's exact extraction.
      const sessionId = matchGroups[0]?.players[0]?.sessionId ?? matchGroups[1]?.players[0]?.sessionId;
      startGame({ players, sockets, groups, sessionId, afkTimeoutEnabled: true, matchGroups, matchInfo: info });
    },
    ns,
  );

  /**
   * 🌐 REST → live-process bridge for the full hosted ticket lifecycle —
   * mirrors checkers'/ludo's own inline copy exactly. Chkobe genuinely
   * had NONE of these six before this change (confirmed by direct grep:
   * checkers/tictactoe/connect4/ludo each had exactly 6
   * socketEventbus.subscribe('hosted:...) registrations; chkobe had 0)
   * — this is what makes katik-server's ticket-based hosted matchmaking
   * (createHostedTicket → addPlayerToTicket → promoteTicket →
   * startHostedMatch) actually reach chkobe's live process at all.
   * Subscribed once here, at module-load time, not per-connection.
   */
  socketEventbus.subscribe('hosted:submit_group_request', ({ game, tenantId, config, playerIds, callback }: HostedSubmitGroupPayload) => {
    if (game !== GAME) return;
    const players = playerIds
      .map((pid) => {
        const conn = matchmaker.getConnectedPlayer(pid);
        return conn ? { playerId: pid, socketId: conn.socketId, username: conn.username, rating: 1, sessionId: conn.sessionId } : null;
      })
      .filter((p): p is NonNullable<typeof p> => p !== null);

    if (players.length < config.groupMinSize) { callback(null); return; }

    const group: MatchGroup = { id: uuidv4(), players, rating: 1, createdAt: Date.now() };
    matchmaker.submitGroup(GAME, tenantId, group, config);
    callback({ groupId: group.id, playerCount: players.length });
  });

  socketEventbus.subscribe('hosted:start_match_request', ({ game, tenantId, config, groupIds, callback }: HostedStartMatchPayload) => {
    if (game !== GAME) return;
    const pool = matchmaker.getPool(GAME, tenantId, config);
    const groups = pool.filter((g) => groupIds.includes(g.id));
    if (groups.length < config.minGroups) { callback(null); return; }
    // Said before anything starts: a table the deck cannot deal is refused, not started.
    const seats = groups.reduce((n, g) => n + g.players.length, 0);
    const plan = dealPlan(seats, CHKOBE_RULES.initialHandSize);
    if (!plan.ok) { callback({ error: 'cannot_deal', message: `A chkobe table of ${seats} players cannot be dealt (${plan.reason})` }); return; }
    matchmaker.startMatch(GAME, tenantId, groups, config, { origin: 'hosted_rest' });
    callback({ groupCount: groups.length });
  });

  socketEventbus.subscribe('hosted:get_pool_request', ({ game, tenantId, config, callback }: HostedGetPoolPayload) => {
    if (game !== GAME) return;
    callback(matchmaker.getPool(GAME, tenantId, config));
  });

  socketEventbus.subscribe('hosted:create_ticket_request', ({ game, tenantId, config, callback }: HostedCreateTicketPayload) => {
    if (game !== GAME) return;
    callback({ ticketId: matchmaker.createHostedTicket(GAME, tenantId, config) });
  });

  socketEventbus.subscribe('hosted:add_player_request', ({ game, tenantId, config, ticketId, playerId, callback }: HostedAddPlayerPayload) => {
    if (game !== GAME) return;
    callback(matchmaker.addPlayerToHostedTicket(GAME, tenantId, ticketId, playerId, config));
  });

  socketEventbus.subscribe('hosted:promote_ticket_request', ({ game, tenantId, config, ticketId, callback }: HostedPromoteTicketPayload) => {
    if (game !== GAME) return;
    callback(matchmaker.promoteHostedTicket(GAME, tenantId, ticketId, config));
  });

  ns.on('connection', (socket: Socket) => {
    console.log(`[${GAME}] connect ${socket.id}`);

    /**
     * 🔌 Registers this connection the instant it authenticates — same
     * registry + reasoning as checkers'/fight-arena's own copy. Chkobe
     * previously got this for free via registerMatchmakingHandlers;
     * needs its own copy now that it's off that shared function (see
     * the module-level comment on why: that function's internal
     * ensureHostedBridge calls the OLD 2-arg getPool signature, which
     * doesn't compile against GroupMatchmakerV2's required 3-arg one —
     * upgrading the matchmaker class while still calling the shared
     * function would have broken it, not fixed it).
     */
    const connSession = requireSession(socket);
    if (connSession?.playerId) {
      matchmaker.registerConnection(connSession.playerId, socket.id, connSession.displayName ?? connSession.playerId, connSession.sessionId);
      import('../../gaas/service').then(({ updatePlayerConnectionInfo }) =>
        updatePlayerConnectionInfo(connSession.sessionId, GAME, connSession.playerId, {
          socketId: socket.id, connectedAt: Date.now(),
        })
      ).catch(() => {});
      socket.on('disconnect', () => {
        matchmaker.unregisterConnection(connSession.playerId);
        import('../../gaas/service').then(({ updatePlayerConnectionInfo }) =>
          updatePlayerConnectionInfo(connSession.sessionId, GAME, connSession.playerId, {
            disconnectedAt: Date.now(),
          })
        ).catch(() => {});
      });
    }

    // ── Matchmaking: join queue ──────────────────────────────────────────
    socket.on('matchmaking:join', async (data: {
      username: string; playerId?: string; elo?: number; sessionId?: string;
    }) => {
      if (data.playerId && !requireOwnPlayerId(socket, data.playerId)) return;
      const playerId = data.playerId || uuidv4();
      let tenantId = '__no_session__';
      if (data.sessionId) {
        try {
          const { getSessionById } = await import('../../gaas/service');
          const session = await getSessionById(data.sessionId, GAME);
          if (session?.tenantId) tenantId = session.tenantId;
        } catch {}
      }
      matchmaker.joinQueue(GAME, tenantId, {
        playerId, socketId: socket.id, username: data.username, rating: 1, sessionId: data.sessionId,
      }, getMatchConfig(GAME));
    });

    socket.on('matchmaking:leave', (data: { playerId: string }) => {
      matchmaker.leaveQueueBySocketId(GAME, socket.id);
    });

    // ── Private room: host creates ─────────────────────────────────────────
    socket.on('private:create', async (data: { username: string; playerId?: string; elo?: number; sessionId?: string }) => {
      const config = getMatchConfig(GAME);
      let tenantId: string | undefined;
      let mode: 'live' | 'test' | 'training' | undefined;
      if (data.sessionId) {
        try {
          const { getSessionById } = await import('../../gaas/service');
          const session = await getSessionById(data.sessionId, GAME);
          if (session) { tenantId = session.tenantId; mode = session.mode; }
        } catch {}
      }
      if (data.playerId && !requireOwnPlayerId(socket, data.playerId)) return;
      const playerId = data.playerId || uuidv4();
      const player: Player = { id: playerId, socketId: socket.id, username: data.username, elo: data.elo ?? DEFAULT_ELO };
      const roomCode = generateRoomCode();
      const totalPlayers = config.groupMaxSize * config.maxGroups;
      const room = gameStateManager.createPrivateRoom(GAME, totalPlayers, player, roomCode, tenantId, mode);
      socket.join(room.id);
      socket.emit('private:created', { roomId: room.id, roomCode, playerId });
      if (data.sessionId) gameStateManager.updateGameState(room.id, { sessionId: data.sessionId });
    });

    // ── Private room: guest(s) join by code ─────────────────────────────────
    // Total player threshold is groupMaxSize * maxGroups, NOT just
    // maxGroups — chkobe's own config allows up to 2 players PER team
    // (groupMaxSize:2), unlike ludo where groupMaxSize is always 1 (so
    // maxGroups alone happens to equal the total player count there,
    // but that's a ludo-specific coincidence, not something safe to
    // copy verbatim here).
    socket.on('private:join', async (data: { username: string; playerId?: string; elo?: number; roomCode: string; sessionId?: string; afkTimeoutEnabled?: boolean }) => {
      const config = getMatchConfig(GAME);
      const totalPlayers = config.groupMaxSize * config.maxGroups;
      let joinerTenantId: string | undefined;
      let joinerMode: 'live' | 'test' | 'training' | undefined;
      if (data.sessionId) {
        try {
          const { getSessionById } = await import('../../gaas/service');
          const session = await getSessionById(data.sessionId, GAME);
          if (session) { joinerTenantId = session.tenantId; joinerMode = session.mode; }
        } catch {}
      }

      const room = gameStateManager.getRoomByCode(data.roomCode, joinerTenantId);
      if (!room) { socket.emit('error', { message: 'Room not found', code: 'ROOM_NOT_FOUND' }); return; }
      if (room.gameType !== GAME) { socket.emit('error', { message: 'Wrong game', code: 'WRONG_GAME' }); return; }
      if (room.state !== 'waiting') { socket.emit('error', { message: 'Room already started', code: 'ROOM_STARTED' }); return; }
      if (room.players.length >= totalPlayers) { socket.emit('error', { message: 'Room is full', code: 'ROOM_FULL' }); return; }

      if (room.tenantId && joinerTenantId && room.mode) {
        if (room.mode !== joinerMode) {
          socket.emit('error', { message: 'Session mode mismatch', code: 'MODE_MISMATCH' }); return;
        }
        if (room.mode !== 'training' && room.tenantId !== joinerTenantId) {
          socket.emit('error', { message: 'Room belongs to a different tenant', code: 'TENANT_MISMATCH' }); return;
        }
      }

      if (data.playerId && !requireOwnPlayerId(socket, data.playerId)) return;
      const playerId = data.playerId || uuidv4();
      const player: Player = { id: playerId, socketId: socket.id, username: data.username, elo: data.elo ?? DEFAULT_ELO };
      gameStateManager.addPlayerToRoom(room.id, player);
      socket.join(room.id);

      ns.to(room.id).emit('private:player_joined', { playerId, username: data.username, playerCount: room.players.length });

      if (room.players.length === totalPlayers) {
        const sockets = room.players.map(p => (p.socketId === socket.id ? socket : ns.sockets.get(p.socketId)) ?? null);
        startGame({ players: room.players, sockets, sessionId: data.sessionId, afkTimeoutEnabled: data.afkTimeoutEnabled !== false });
      }
    });

    // ── Hosted room: host creates ────────────────────────────────────────
    socket.on('hosted:create', async (data: { username: string; playerId?: string; elo?: number; sessionId?: string }) => {
      const config = getMatchConfig(GAME);
      let tenantId: string | undefined;
      let mode: 'live' | 'test' | 'training' | undefined;
      let roomCode = generateRoomCode();
      if (data.sessionId) {
        try {
          const { getSessionById } = await import('../../gaas/service');
          const session = await getSessionById(data.sessionId, GAME);
          if (session) { tenantId = session.tenantId; mode = session.mode; }
          if (session?.roomCode) roomCode = session.roomCode;
        } catch {}
      }
      if (data.playerId && !requireOwnPlayerId(socket, data.playerId)) return;
      const playerId = data.playerId || uuidv4();
      const player: Player = { id: playerId, socketId: socket.id, username: data.username, elo: data.elo ?? DEFAULT_ELO };
      const totalPlayers = config.groupMaxSize * config.maxGroups;
      const room = gameStateManager.createPrivateRoom(GAME, totalPlayers, player, roomCode, tenantId, mode, 'hosted');
      socket.join(room.id);
      socket.emit('private:created', { roomId: room.id, roomCode, playerId });
      if (data.sessionId) gameStateManager.updateGameState(room.id, { sessionId: data.sessionId });
    });

    /**
     * 🏢 hosted:submit_group / hosted:start_match — direct-socket
     * versions, for a tenant connected via its own socket rather than
     * REST. Mirrors checkers'/fight-arena's own inline copies exactly.
     */
    /**
     * ⚠️ USE AT YOUR OWN RISK. Supported, not deprecated, but these two events trust the client. The ids in `playerIds` are
     * NOT compared with the caller, so any connected player can name any other connected, free player into a match. Players
     * already in a room, the public queue or a hosted group are refused (see GroupMatchmaker.busyReason). With a live backend,
     * prefer the REST routes: the API key proves who is asking. A match started this way says so in its `match.started`
     * webhook (`origin: 'hosted_socket'`, `initiatedBy`), and the tenant can stop it with POST /v1/rooms/:roomId/abort.
     */
    socket.on('hosted:submit_group', (data: { playerIds: string[] }) => {
      const session = requireSession(socket);
      const config = session?.matchConfig ?? getMatchConfig(GAME);
      const tenantId = session?.tenantId ?? '__no_session__';

      const players = data.playerIds
        .map((pid) => {
          const conn = matchmaker.getConnectedPlayer(pid);
          return conn ? { playerId: pid, socketId: conn.socketId, username: conn.username, rating: 1, sessionId: conn.sessionId } : null;
        })
        .filter((p): p is NonNullable<typeof p> => p !== null);

      if (players.length < config.groupMinSize) {
        socket.emit('error', { message: 'Not enough valid players for group', code: 'INVALID_GROUP' });
        return;
      }

      const group: MatchGroup = { id: uuidv4(), players, rating: 1, createdAt: Date.now() };
      matchmaker.submitGroup(GAME, tenantId, group, config);
      socket.emit('hosted:group_submitted', { groupId: group.id, playerCount: players.length });
    });

    socket.on('hosted:start_match', (data: { groupIds: string[] }) => {
      const session = requireSession(socket);
      const config = session?.matchConfig ?? getMatchConfig(GAME);
      const tenantId = session?.tenantId ?? '__no_session__';

      const pool = matchmaker.getPool(GAME, tenantId, config);
      const groups = pool.filter(g => data.groupIds.includes(g.id));
      if (groups.length < config.minGroups) {
        socket.emit('error', { message: 'Not enough groups to start match', code: 'NOT_ENOUGH_GROUPS' });
        return;
      }
      matchmaker.startMatch(GAME, tenantId, groups, config, {
        origin: 'hosted_socket',
        ...(session?.playerId ? { initiatedBy: { playerId: session.playerId, sessionId: session.sessionId } } : {}),
      });
      socket.emit('hosted:match_started', { groupCount: groups.length });
    });

    // ── Play a card ────────────────────────────────────────────────────────
    socket.on('chkobe:play', (data: {
      roomId: string; playerId: string; cardId: string; declaredSuit?: Suit; declareCheck?: boolean;
    }) => {
      const room = gameStateManager.getRoom(data.roomId);
      if (!room || room.state !== 'playing') { socket.emit('error', { message: 'Game not in progress' }); return; }
      if (!ownsSeat(socket, room, data.playerId)) { socket.emit('error', { message: 'Not your seat' }); return; }
      const played = doPlay(data.roomId, data.playerId, data);
      if (!played.ok) socket.emit('error', { message: played.error });
    });

    // ── Draw card(s) ───────────────────────────────────────────────────────
    socket.on('chkobe:draw', (data: { roomId: string; playerId: string }) => {
      const room = gameStateManager.getRoom(data.roomId);
      if (!room || room.state !== 'playing') { socket.emit('error', { message: 'Game not in progress' }); return; }
      if (!ownsSeat(socket, room, data.playerId)) { socket.emit('error', { message: 'Not your seat' }); return; }
      const drew = doDraw(data.roomId, data.playerId);
      if (!drew.ok) socket.emit('error', { message: drew.error });
    });

    registerBaseHandlers(socket, ns, GAME, emitGameOver, (_s, room) => {
      const gd = room.gameData as ChkobeGameData;
      const playerId = gameStateManager.getRoomBySocketId(_s.id)?.players.find(p => p.socketId === _s.id)?.id;
      // publicState/rules/turnDirection mirror game:started, so a client that
      // dropped and came back can rebuild the table from this alone.
      return {
        hand: gd.gameState.players.find(p => p.id === playerId)?.hand ?? [],
        publicState: gd.engine.getPublicState(playerId),
        rules: gd.engine.getRules(),
        turnDirection: gd.engine.getRules().turnDirection,
        rulesVersion: RULES_VERSION,
      };
    }, (socketId) => matchmaker.leaveQueueBySocketId(GAME, socketId), (room) => {
      // getPublicState() with no player id shows every hand as hidden (only a hand count), so a viewer sees the table
      // exactly as an opponent would — never anyone's cards.
      const gd = room.gameData as ChkobeGameData;
      return { publicState: gd.engine.getPublicState(), rules: gd.engine.getRules(), turnDirection: gd.engine.getRules().turnDirection };
    }, {
      onSeatLeft: (roomId, playerId) => dropSeatFromGame(roomId, playerId, 'resignation'),
      holdsPlace: (roomId, playerId) => ((gameStateManager.getRoom(roomId)?.gameData as ChkobeGameData | undefined)?.gameState.winners ?? []).includes(playerId),
    });
  });

};