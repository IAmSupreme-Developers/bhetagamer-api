import { Namespace } from 'socket.io';
import { v4 as uuidv4 } from 'uuid';
import { MatchPlayer, MatchGroup, MatchConfig, GameType, MatchStartInfo } from '../gaas/types';
import { dispatchWebhook } from '../gaas/events';
import { gameStateManager } from './GameStateManager';
import { tableProblem } from '../games/shared/game-configs';

/**
 * 📄 FILE PURPOSE
 * ────────────────────────────────────────────────────────────────────
 * V2 — unifies what the original GroupMatchmaker.ts kept as two
 * genuinely separate systems (auto-queue Tickets in `partitions`, and
 * hosted MatchGroups in a completely separate `hostedPool`) into ONE
 * model. Both are now Tickets, living in the same `partitions` map —
 * but a new `matchmakingType` field, present on the ticket itself (not
 * just buried in config), keeps them structurally incapable of ever
 * mixing: it's baked directly into the partition key, so an 'auto'
 * ticket and a 'hosted' ticket for the exact same game/tenant/config
 * still land in two different buckets.
 *
 * 🎯 WHY THIS EXISTS
 * The original split was deliberate at the time — hosted matchmaking
 * was built as "the opposite of tickets" specifically to guarantee it
 * could never get swept into the auto-queue's timers/rebalance
 * fallback. That guarantee was real and correct. But it came at a
 * cost: hosted never got tickets' actual LIFECYCLE (forming → pooled,
 * a real stage a team moves through) — it only ever supported "hand me
 * every player at once, right now." Requested directly: hosted should
 * have the same structured lifecycle tickets already have — setting
 * teams, pooling them, combining into a match with a real ID — just
 * with every automatic trigger gated off unless explicitly called.
 * `matchmakingType` is how both goals are kept true at once: same
 * underlying object and mechanism, isolated by construction, not by
 * remembering to keep two systems apart.
 *
 * 🔄 MIGRATION NOTE: this file exists ALONGSIDE the original
 * GroupMatchmaker.ts, not in place of it. Each game switches its own
 * import to this file one at a time, gets tested, then the next game
 * moves. The old file is only deleted once every game has migrated.
 * Checkers is the first.
 */

/**
 * A queued unit — a solo player or an already-formed group, moving
 * through forming → pooled → (removed, locked into a starting match).
 * A ticket stays in the SAME partition array for its whole life and
 * just changes its own `status` field — there's no second place for it
 * to have gone missing from or gotten duplicated into.
 */
interface Ticket {
  id: string;
  players: MatchPlayer[];
  status: 'forming' | 'pooled';
  createdAt: number;
  /**
   * 🏷️ NEW — which matchmaking process this ticket belongs to. Not
   * optional: every ticket has to say what it is. Two values exist
   * today — `'auto'` (the public queue, joinQueue/leaveQueue, timers
   * and rebalance all apply) and `'hosted'` (a tenant's own server
   * drives every stage explicitly, nothing automatic ever fires) — but
   * this is a plain string, not a closed union, specifically so a
   * future third kind (e.g. `'private'`) doesn't require touching this
   * type at all, just choosing a new string for it.
   */
  matchmakingType: string;
  /** Reserved, unused. A real persistent-party feature (players who
   *  queue together repeatedly under one identity) would hang off this
   *  — not building that now, just not designing it out of the shape. */
  partyId?: string;
}

/**
 * 🏷️ The "group of groups" level — what a set of pooled hosted tickets
 * becomes once combined into an actual match. Same matchmakingType
 * field, same reasoning: this object is self-describing, not something
 * you have to infer from context. Exists specifically for hosted
 * (`startMatch`) — the auto-queue's equivalent concept is
 * `startingMatches`' entries, which already carry `tickets` +
 * `partitionKey`; this is the hosted-side counterpart, kept as its own
 * named type since hosted's version has no countdown/timer attached to
 * it at all.
 */
interface HostedMatch {
  id: string;
  matchmakingType: string; // always 'hosted' today, kept explicit rather than assumed
  tickets: Ticket[];
  createdAt: number;
}

type OnMatchFound = (game: string, groups: MatchGroup[], config: MatchConfig, info?: MatchStartInfo) => void;

export class GroupMatchmaker {
  // ── Unified: tickets, partitioned by game + tenantId + config + matchmakingType ──

  private partitions = new Map<string, Ticket[]>();          // partitionKey -> tickets (any status, any matchmakingType — but a given key only ever holds ONE matchmakingType, since it's baked into the key itself)
  private playerToPartition = new Map<string, string>();     // playerId -> partitionKey, valid for the player's whole time in the system (forming, pooled, or locked into a starting countdown) — AUTO-QUEUE ONLY, see joinQueue's own note
  private socketToPlayer = new Map<string, string>();        // socketId -> playerId

  private groupTimers = new Map<string, ReturnType<typeof setTimeout>>();       // keyed by partitionKey — AUTO-QUEUE ONLY, never scheduled for a 'hosted' partition
  private groupTimerExpiresAt = new Map<string, number>();
  private lobbyTimers = new Map<string, ReturnType<typeof setTimeout>>();       // keyed by partitionKey — AUTO-QUEUE ONLY
  private lobbyTimerExpiresAt = new Map<string, number>();

  // Locked-in AUTO-QUEUE matches waiting out their final start countdown.
  private startingMatches = new Map<string, { partitionKey: string; game: string; tickets: Ticket[]; timer: ReturnType<typeof setTimeout> }>();

  private static readonly START_COUNTDOWN_MS = 3_000;

  // Real, referenceable hosted matches — created the instant startMatch
  // fires (no countdown, matches hosted's existing "right now" behavior
  // exactly), but now a real object with its own id instead of only
  // ever existing as a transient function-call side effect.
  private hostedMatches = new Map<string, HostedMatch>();

  constructor(
    private onMatchFound: OnMatchFound,
    private namespace: Namespace,
  ) {}

  // ── Partition key ───────────────────────────────────────────────

  /**
   * 🎯 Deterministic fingerprint of tenant + matchmakingType + a
   * config's matchmaking-relevant fields.
   * 📥 Takes: game, tenantId, the resolved config, and matchmakingType
   *   (defaults to 'auto' — every EXISTING joinQueue call site keeps
   *   working unchanged, since it never had to know this parameter
   *   existed before).
   * 📤 Returns: an opaque string. Two tickets land in the same
   *   partition only if EVERY one of these matches exactly — different
   *   tenant, different rules, or different matchmakingType each
   *   produce a structurally different bucket, not just a
   *   conventionally-separate one.
   */
  private partitionKey(game: string, tenantId: string, config: MatchConfig, matchmakingType: string = 'auto'): string {
    return `${game}::${tenantId}::${matchmakingType}::${config.groupMinSize}-${config.groupMaxSize}-${config.groupWaitMs}-${config.minGroups}-${config.maxGroups}-${config.lobbyWaitMs}`;
  }

  // ── Stage 1: Queue → Ticket (auto-queue — unchanged behavior) ────

  /**
   * 🎯 Public auto-queue join — UNCHANGED behavior from the original
   * file. Every ticket this creates gets matchmakingType:'auto'
   * explicitly, which is what keeps it in a completely different
   * partition from anything hosted creates, even for the identical
   * game/tenant/config.
   */
  joinQueue(game: string, tenantId: string, player: MatchPlayer, config: MatchConfig, groupId?: string): void {
    const key = this.partitionKey(game, tenantId, config, 'auto');
    const tickets = this.partitions.get(key) ?? [];

    let target: Ticket | undefined;
    if (groupId) {
      target = tickets.find(t => t.id === groupId && t.players.length < config.groupMaxSize);
      if (!target && tickets.some(t => t.id === groupId)) {
        throw new Error(`Group ${groupId} is full`);
      }
    }
    if (!target) {
      target = tickets.find(t =>
        (groupId ? t.id === groupId : true) &&
        t.status === 'forming' &&
        t.players.length < config.groupMaxSize &&
        !t.players.find(p => p.playerId === player.playerId)
      );
    }

    if (target) {
      target.players.push(player);
      this.playerToPartition.set(player.playerId, key);
      this.socketToPlayer.set(player.socketId, player.playerId);
      if (!this.groupTimers.has(key)) this.scheduleGroupCheck(key, game, config);
      this.notifyGroupWait(key, target, config);
      if (target.players.length >= config.groupMaxSize) this.promoteTicket(key, game, target, config);
      return;
    }

    if (!groupId) {
      const poolTarget = tickets.find(t =>
        t.status === 'pooled' &&
        t.players.length < config.groupMaxSize &&
        !t.players.find(p => p.playerId === player.playerId)
      );
      if (poolTarget) {
        poolTarget.players.push(player);
        this.playerToPartition.set(player.playerId, key);
        this.socketToPlayer.set(player.socketId, player.playerId);
        this.notifyGrouped(key, game, poolTarget, config);
        this.checkLobbyReadiness(key, game, config);
        return;
      }
    }

    const fresh: Ticket = { id: groupId || uuidv4(), players: [player], status: 'forming', createdAt: Date.now(), matchmakingType: 'auto' };
    tickets.push(fresh);
    this.partitions.set(key, tickets);
    this.playerToPartition.set(player.playerId, key);
    this.socketToPlayer.set(player.socketId, player.playerId);
    if (!this.groupTimers.has(key)) this.scheduleGroupCheck(key, game, config);
    this.notifyGroupWait(key, fresh, config);
    if (fresh.players.length >= config.groupMaxSize) this.promoteTicket(key, game, fresh, config);
  }

  // ── Hosted matchmaking — same tickets, same partitions map, ──────
  // ── zero automatic timers, every stage tenant-triggered ──────────

  /**
   * 🎯 Skip queue — submit a pre-formed group as a real, pooled ticket.
   * 📥 Takes: game, tenantId, a MatchGroup (kept as the external shape
   *   every existing caller — katik, checkers' socket handlers — already
   *   sends; converted to a Ticket internally, not exposed outward).
   * 📤 Returns: nothing (unchanged from before) — the resulting
   *   ticket's id IS the group's own id (see below), so existing
   *   callers reading `group.id` back still get the right value with
   *   zero changes needed on their end.
   * ⚠️ Deliberately calls NEITHER scheduleGroupCheck NOR
   *   checkLobbyReadiness — that's the entire mechanism that makes this
   *   safe from automatic rebalance. A 'hosted' partition NEVER gets a
   *   timer scheduled against it by anything in this file, because
   *   nothing hosted-side ever calls the two functions that schedule
   *   one.
   */
  submitGroup(game: string, tenantId: string, group: MatchGroup, config: MatchConfig): void {
    const key = this.partitionKey(game, tenantId, config, 'hosted');
    const tickets = this.partitions.get(key) ?? [];
    // status: 'pooled' immediately, not 'forming' — submitGroup already
    // receives every player at once (unlike joinQueue, which builds a
    // ticket up one player at a time), so there's no "still forming"
    // stage for it to ever pass through.
    const ticket: Ticket = { id: group.id, players: group.players, status: 'pooled', createdAt: group.createdAt, matchmakingType: 'hosted' };
    tickets.push(ticket);
    this.partitions.set(key, tickets);
  }

  /**
   * 🎯 The actual "setting teams" capability — creates an EMPTY, real
   *   ticket (status:'forming') that a tenant can add players to over
   *   multiple separate calls, unlike submitGroup which only ever
   *   accepts a complete team in one shot. This is what closes the gap
   *   flagged before any of this was built: hosted never had a way to
   *   build a team up gradually, only "hand me everyone at once."
   * 📥 Takes: game, tenantId, config.
   * 📤 Returns: the fresh ticket's id — nothing else about it is
   *   returned here; addPlayerToHostedTicket/getPool are how a tenant
   *   inspects it afterward.
   */
  createHostedTicket(game: string, tenantId: string, config: MatchConfig): string {
    const key = this.partitionKey(game, tenantId, config, 'hosted');
    const tickets = this.partitions.get(key) ?? [];
    const ticket: Ticket = { id: uuidv4(), players: [], status: 'forming', createdAt: Date.now(), matchmakingType: 'hosted' };
    tickets.push(ticket);
    this.partitions.set(key, tickets);
    return ticket.id;
  }

  /**
   * 🎯 Adds one specific, already-connected player to one specific,
   *   still-forming hosted ticket, by id — the tenant chooses exactly
   *   which ticket a player joins, unlike joinQueue's auto-matching.
   * 📥 Takes: game, tenantId, the ticketId (from createHostedTicket),
   *   the playerId to add (resolved via the SAME connectedPlayers
   *   registry submitGroup already uses — a REST-only tenant server
   *   still never needs to supply a socketId it couldn't know), config.
   * 📤 Returns: 'ok' on success; 'ticket_not_found' if that id doesn't
   *   exist or isn't 'forming' anymore (already promoted, or never
   *   existed); 'not_connected' if the player isn't currently resolvable
   *   via getConnection; 'busy' if the player is connected but already in a
   *   room, the queue or another hosted group (see busyReason); 'full' if the ticket's already at
   *   groupMaxSize. A caller can act on the specific reason rather than
   *   a bare boolean.
   */
  addPlayerToHostedTicket(game: string, tenantId: string, ticketId: string, playerId: string, config: MatchConfig): 'ok' | 'ticket_not_found' | 'not_connected' | 'busy' | 'full' {
    const key = this.partitionKey(game, tenantId, config, 'hosted');
    const tickets = this.partitions.get(key) ?? [];
    const ticket = tickets.find(t => t.id === ticketId && t.status === 'forming');
    if (!ticket) return 'ticket_not_found';
    if (ticket.players.length >= config.groupMaxSize) return 'full';

    if (ticket.players.some(p => p.playerId === playerId)) return 'ok'; // already in it — idempotent, not an error (checked first: being in THIS ticket must not count as busy)
    const conn = this.getConnection(playerId);
    if (!conn) return 'not_connected';
    if (this.busyReason(playerId)) return 'busy';

    ticket.players.push({ playerId, socketId: conn.socketId, username: conn.username, rating: 1, sessionId: conn.sessionId });
    return 'ok';
  }

  /**
   * 🎯 Explicitly promotes a still-forming hosted ticket to pooled —
   *   the tenant decides a team is "done," not a size threshold, not a
   *   timer (there is no timer for hosted, ever). Once pooled, the
   *   ticket shows up in getPool() and becomes eligible for startMatch.
   * 📥 Takes: game, tenantId, ticketId, config.
   * 📤 Returns: the promoted ticket as a MatchGroup (external shape,
   *   same as submitGroup/getPool return), or null if that id doesn't
   *   exist or wasn't 'forming'. Doesn't enforce groupMinSize here —
   *   deliberately: a tenant might legitimately want to pool a team
   *   they know is short on purpose (e.g. to combine with a rebalance
   *   call afterward) — "full control" means not second-guessing that.
   */
  promoteHostedTicket(game: string, tenantId: string, ticketId: string, config: MatchConfig): MatchGroup | null {
    const key = this.partitionKey(game, tenantId, config, 'hosted');
    const tickets = this.partitions.get(key) ?? [];
    const ticket = tickets.find(t => t.id === ticketId && t.status === 'forming');
    if (!ticket) return null;
    ticket.status = 'pooled';
    return { id: ticket.id, players: ticket.players, rating: 1, createdAt: ticket.createdAt };
  }

  /**
   * 🎯 Start a match right now, exactly as specified — no wait, no
   *   starting countdown, matching hosted's existing behavior exactly.
   * 📥 Takes: game, tenantId, the exact MatchGroups the tenant chose to
   *   combine, config.
   * 📤 Side effect: creates a real HostedMatch record (own id, kept in
   *   `hostedMatches`) before calling onMatchFound — new capability,
   *   not previously possible, since before this there was never an
   *   object representing "this specific combination of groups" that
   *   outlived the single function call. Not currently returned to any
   *   caller (every existing caller ignores the return value and just
   *   trusts onMatchFound firing) — the record exists for future
   *   reference/inspection, not because anything reads it yet.
   */
  startMatch(game: string, tenantId: string, groups: MatchGroup[], config: MatchConfig, info: MatchStartInfo = { origin: 'hosted' }): void {
    // A table the game does not seat is refused BEFORE the pool is touched, so the tenant can start again with other groups. (handOff below
    // checks again; that second look is what guarantees no path reaches a game without one.)
    if (this.refuseUnseatable(game, groups)) return;

    const key = this.partitionKey(game, tenantId, config, 'hosted');
    const pool = this.partitions.get(key) ?? [];
    const groupIds = new Set(groups.map(g => g.id));
    const matched = pool.filter(t => groupIds.has(t.id));
    const remaining = pool.filter(t => !groupIds.has(t.id));
    if (remaining.length === 0) this.partitions.delete(key);
    else this.partitions.set(key, remaining);

    const matchId = uuidv4();
    this.hostedMatches.set(matchId, { id: matchId, matchmakingType: 'hosted', tickets: matched, createdAt: Date.now() });

    this.handOff(game, groups, config, info);
  }

  /**
   * 🚪 The one gate between the matchmaker and a game. The game's table (GAME_TABLES in shared/game-configs.ts: how many groups, how many
   * players a group) is checked here, so every game's handlers can trust the table they are handed. A table that does not fit is never
   * handed over: the players are told (`error`, code TABLE_NOT_SUPPORTED) and the reason is logged. Returns true when refused.
   */
  private refuseUnseatable(game: string, groups: MatchGroup[]): boolean {
    const problem = tableProblem(game, { groups: groups.length, groupSizes: groups.map((g) => g.players.length) });
    if (!problem) return false;
    console.warn('[matchmaker] refused to start a match: ' + problem);
    for (const g of groups) for (const p of g.players) if (p.socketId) this.namespace.to(p.socketId).emit('error', { message: problem, code: 'TABLE_NOT_SUPPORTED' });
    return true;
  }

  /**
   * 🚪 Every match, hosted (startMatch) or from the queue (finishMatch), goes to its game through here and nowhere else: this is the only
   * place onMatchFound is called, and test/group-games.test.ts fails if that stops being true.
   */
  private handOff(game: string, groups: MatchGroup[], config: MatchConfig, info: MatchStartInfo): void {
    if (this.refuseUnseatable(game, groups)) return;
    this.onMatchFound(game, groups, config, info);
  }

  /**
   * 🎯 For a tenant's cherry-pick UI — hosted-only, deliberately never
   *   reaches into any 'auto' partition. A tenant has no reason to see
   *   the auto-matching system's internal state, only what they
   *   themselves staged via submitGroup.
   * 📥 Takes: game, tenantId. Needs `config` too now, unlike the
   *   original file's version — the partition key includes config, so
   *   without it there's no single unambiguous partition to read from
   *   (a tenant could in principle have staged groups under more than
   *   one config shape). Existing callers already have `config` in
   *   scope everywhere getPool is called, so this isn't a new lookup,
   *   just a new parameter.
   * 📤 Returns: MatchGroup[] — same external shape as before, tickets
   *   never cross this boundary.
   */
  getPool(game: string, tenantId: string, config: MatchConfig): MatchGroup[] {
    const key = this.partitionKey(game, tenantId, config, 'hosted');
    const tickets = this.partitions.get(key) ?? [];
    return tickets.map(t => ({ id: t.id, players: t.players, rating: 1, createdAt: t.createdAt }));
  }

  // ── Connected-players registry (unchanged) ───────────────────────

  private connectedPlayers = new Map<string, { socketId: string; username: string; sessionId?: string }>();

  /**
   * 🔌 `sessionId` is optional and new — the REST hosted-ticket bridges
   * (addPlayerToHostedTicket/submitGroup below) resolve a bare playerId
   * string into a full MatchPlayer via this registry, and until now that
   * MatchPlayer never carried a sessionId at all, because nothing here
   * ever stored one. That made it structurally impossible for a hosted
   * match's `match.started`/`game.ended` webhooks to report which
   * session(s) actually took part — real gap for a tenant like katika,
   * where every hosted player mints their OWN independent session
   * (unlike auto-queue, where sessionId already flows through
   * joinQueue's own player argument). Passing it here at connect time
   * (from the socket's own verified session) closes that gap.
   */
  registerConnection(playerId: string, socketId: string, username: string, sessionId?: string): void {
    this.connectedPlayers.set(playerId, { socketId, username, sessionId });
  }

  unregisterConnection(playerId: string): void {
    this.connectedPlayers.delete(playerId);
  }

  /** The raw registry entry: is this player's socket connected right now? Says nothing about whether they are free. */
  getConnection(playerId: string): { socketId: string; username: string; sessionId?: string } | undefined {
    return this.connectedPlayers.get(playerId);
  }

  /**
   * Who a hosted group may be built from: a player who is connected AND free. Every game's hosted code (REST bridge and
   * socket event alike) resolves its player ids through this one function, so a busy player simply does not resolve,
   * exactly like one who is not connected. Use getConnection for the raw "is the socket up" answer.
   */
  getConnectedPlayer(playerId: string): { socketId: string; username: string; sessionId?: string } | undefined {
    const conn = this.connectedPlayers.get(playerId);
    if (!conn || this.busyReason(playerId)) return undefined;
    return conn;
  }

  /**
   * Why a connected player cannot be put into a hosted group right now, or null when they are free.
   *   in_room   a room of any game that is not finished holds their seat (waiting, playing, or paused for a dropped
   *             socket, so the reconnect window counts: they must be able to get their seat back first)
   *   in_queue  they are in the public queue (joinQueue), including a countdown that has locked them in
   *   in_group  a hosted ticket (forming or pooled) already holds them on THIS connection. An entry left by an older
   *             socket does not count: a player who dropped and came back is not stuck behind a stale entry.
   * Scans (rooms, tickets): cheap at today's sizes; index it if rooms ever number in the tens of thousands.
   */
  busyReason(playerId: string): 'in_room' | 'in_queue' | 'in_group' | null {
    for (const room of gameStateManager.getActiveRooms()) {
      if (room.state !== 'finished' && room.players.some(p => p.id === playerId)) return 'in_room';
    }
    if (this.playerToPartition.has(playerId)) return 'in_queue';
    const socketId = this.connectedPlayers.get(playerId)?.socketId;
    for (const tickets of this.partitions.values()) {
      for (const t of tickets) {
        if (t.matchmakingType !== 'hosted' || (t.status !== 'forming' && t.status !== 'pooled')) continue;
        if (t.players.some(p => p.playerId === playerId && p.socketId === socketId)) return 'in_group';
      }
    }
    return null;
  }

  /**
   * 🎯 On-demand rebalance of the CURRENT hosted pool — same algorithm
   *   the auto-queue's starvation fallback uses internally (tryRebalance,
   *   below), still explicit/tenant-triggered only, still never wired
   *   to any timer. The only real change from the original file's
   *   version: no more MatchGroup↔Ticket adapter needed — the pool IS
   *   already tickets now, so this operates on them directly.
   * 📥 Takes: game, tenantId, config.
   * 📤 Returns: MatchGroup[] | null — same shape as before.
   */
  rebalanceHostedPool(game: string, tenantId: string, config: MatchConfig): MatchGroup[] | null {
    const key = this.partitionKey(game, tenantId, config, 'hosted');
    const pool = this.partitions.get(key) ?? [];
    const result = this.tryRebalance(pool, config, 'hosted');
    if (!result) return null;

    const next = result.leftover ? [result.leftover] : [];
    if (next.length === 0) this.partitions.delete(key);
    else this.partitions.set(key, next);

    return result.teams.map(t => ({ id: t.id, players: t.players, rating: 1, createdAt: t.createdAt }));
  }

  // ── Leave (auto-queue only, unchanged) ────────────────────────────

  leaveQueue(game: string, playerId: string, options?: { force?: boolean }): void {
    const key = this.playerToPartition.get(playerId);
    if (!key) return;

    const tickets = this.partitions.get(key);
    const ticket = tickets?.find(t => t.players.some(p => p.playerId === playerId));

    if (ticket?.status === 'forming') {
      this.removeFromTicket(key, tickets!, ticket, playerId);
      this.playerToPartition.delete(playerId);
      this.socketToPlayer.delete(playerId);
      this.namespace.to(playerId).emit('matchmaking:left', {});
      return;
    }

    if (ticket?.status === 'pooled') {
      if (!options?.force) {
        const p = ticket.players.find(p => p.playerId === playerId)!;
        this.namespace.to(p.socketId).emit('matchmaking:already_grouped', {
          message: 'Cannot leave — your group has already been formed and is being matched.',
        });
        return;
      }
      this.removeFromTicket(key, tickets!, ticket, playerId);
      this.playerToPartition.delete(playerId);
      this.socketToPlayer.delete(playerId);
      this.namespace.to(playerId).emit('matchmaking:left', {});
      return;
    }

    if (!options?.force) {
      for (const entry of this.startingMatches.values()) {
        if (entry.partitionKey !== key) continue;
        for (const t of entry.tickets) {
          const p = t.players.find(p => p.playerId === playerId);
          if (p) {
            this.namespace.to(p.socketId).emit('matchmaking:already_grouped', {
              message: 'Cannot leave — your group has already been formed and is being matched.',
            });
            return;
          }
        }
      }
    }

    this.playerToPartition.delete(playerId);
    this.socketToPlayer.delete(playerId);
  }

  private removeFromTicket(key: string, tickets: Ticket[], ticket: Ticket, playerId: string): void {
    const idx = ticket.players.findIndex(p => p.playerId === playerId);
    if (idx === -1) return;
    ticket.players.splice(idx, 1);
    if (ticket.players.length === 0) {
      const remaining = tickets.filter(t => t !== ticket);
      if (remaining.length === 0) this.partitions.delete(key);
      else this.partitions.set(key, remaining);
    }
  }

  leaveQueueBySocketId(game: string, socketId: string): string | undefined {
    const playerId = this.socketToPlayer.get(socketId);
    if (playerId) {
      this.socketToPlayer.delete(socketId);
      this.leaveQueue(game, playerId, { force: true });
    }
    return playerId;
  }

  toNestedGroups(groups: MatchGroup[]): string[][] {
    return groups.map(g => g.players.map(p => p.playerId));
  }

  // ── Internal: notifications (unchanged) ───────────────────────────

  private notifyGroupWait(key: string, ticket: Ticket, config: MatchConfig): void {
    const members = ticket.players.map(p => ({ playerId: p.playerId, username: p.username }));
    for (const p of ticket.players) {
      this.namespace.to(p.socketId).emit('matchmaking:group_wait', {
        playerId: p.playerId,
        groupSize: ticket.players.length,
        maxGroupSize: config.groupMaxSize,
        members,
        expiresAt: this.groupTimerExpiresAt.get(key),
        waitMs: config.groupWaitMs,
      });
    }
  }

  private notifyGrouped(key: string, game: string, ticket: Ticket, config: MatchConfig): void {
    const members = ticket.players.map(p => ({ playerId: p.playerId, username: p.username }));
    for (const p of ticket.players) {
      this.namespace.to(p.socketId).emit('matchmaking:grouped', {
        groupId: ticket.id,
        playerCount: ticket.players.length,
        groupSize: config.groupMaxSize,
        members,
        expiresAt: this.lobbyTimerExpiresAt.get(key),
        waitMs: config.lobbyWaitMs,
      });
      if (p.sessionId) {
        dispatchWebhook({
          sessionId: p.sessionId,
          game: game as GameType,
          event: 'matchmaking.grouped',
          extra: { groupId: ticket.id, playerCount: ticket.players.length, groupSize: config.groupMaxSize },
        });
      }
    }
  }

  // ── Internal: promotion, lobby readiness (auto-queue only, unchanged) ──

  private promoteTicket(key: string, game: string, ticket: Ticket, config: MatchConfig): void {
    ticket.status = 'pooled';
    this.notifyGrouped(key, game, ticket, config);
    this.checkLobbyReadiness(key, game, config);
  }

  private checkLobbyReadiness(key: string, game: string, config: MatchConfig): void {
    const tickets = this.partitions.get(key) ?? [];
    const pooled = tickets.filter(t => t.status === 'pooled');
    const qualifying = pooled.filter(t => t.players.length >= config.groupMinSize);

    if (qualifying.length >= config.maxGroups) {
      const candidates = [...qualifying].sort((a, b) => a.createdAt - b.createdAt).slice(0, config.maxGroups);
      const allFull = candidates.every(t => t.players.length >= config.groupMaxSize);
      if (allFull) {
        this.clearTimer(this.lobbyTimers, this.lobbyTimerExpiresAt, key);
        this.lockIn(key, game, candidates, config);
        return;
      }
    }

    if (qualifying.length >= config.minGroups && !this.lobbyTimers.has(key)) {
      this.scheduleLobbyCheck(key, game, config);
      return;
    }

    const totalPlayers = pooled.reduce((sum, t) => sum + t.players.length, 0);
    if (totalPlayers >= config.groupMinSize * config.minGroups && !this.lobbyTimers.has(key)) {
      this.scheduleLobbyCheck(key, game, config);
    }
  }

  private finalizeLobby(key: string, game: string, config: MatchConfig): void {
    const tickets = this.partitions.get(key) ?? [];
    const pooled = tickets.filter(t => t.status === 'pooled');
    const qualifying = pooled.filter(t => t.players.length >= config.groupMinSize);

    if (qualifying.length >= config.minGroups) {
      const take = [...qualifying].sort((a, b) => a.createdAt - b.createdAt).slice(0, config.maxGroups);
      this.lockIn(key, game, take, config);
      return;
    }

    const result = this.tryRebalance(pooled, config, 'auto');
    if (result) {
      const nonPooled = tickets.filter(t => t.status !== 'pooled');
      const next = result.leftover ? [...nonPooled, result.leftover] : nonPooled;
      if (next.length === 0) this.partitions.delete(key);
      else this.partitions.set(key, next);
      this.lockIn(key, game, result.teams, config);
    }
  }

  /**
   * 🎯 Splits a set of pooled tickets into as many valid-sized teams as
   *   possible. UNCHANGED algorithm from the original file — only
   *   difference is a new `matchmakingType` parameter, stamped onto
   *   every resulting ticket, since this is now shared by both the
   *   auto-queue's starvation fallback (finalizeLobby, above) AND
   *   hosted's on-demand rebalanceHostedPool. Each call site passes its
   *   own type explicitly — 'auto' or 'hosted' — never inferred.
   */
  private tryRebalance(pooled: Ticket[], config: MatchConfig, matchmakingType: string): { teams: Ticket[]; leftover: Ticket | null } | null {
    const allPlayers = pooled.flatMap(t => t.players);

    const minTeamsForCap = Math.ceil(allPlayers.length / config.groupMaxSize);
    const teamCount = Math.min(config.maxGroups, Math.max(config.minGroups, minTeamsForCap));

    const capacity = teamCount * config.groupMaxSize;
    const usable = allPlayers.slice(0, capacity);
    const leftoverPlayers = allPlayers.slice(capacity);

    if (usable.length < config.groupMinSize * config.minGroups) return null;

    const buckets: MatchPlayer[][] = Array.from({ length: teamCount }, () => []);
    usable.forEach((p, i) => buckets[i % teamCount].push(p));
    if (buckets.some(b => b.length < config.groupMinSize)) return null;

    const now = Date.now();
    const teams: Ticket[] = buckets.map(players => ({ id: uuidv4(), players, status: 'pooled', createdAt: now, matchmakingType }));
    const leftover: Ticket | null = leftoverPlayers.length > 0
      ? { id: uuidv4(), players: leftoverPlayers, status: 'pooled', createdAt: now, matchmakingType }
      : null;

    return { teams, leftover };
  }

  private lockIn(key: string, game: string, tickets: Ticket[], config: MatchConfig): void {
    const lockedIds = new Set(tickets.map(t => t.id));
    const remaining = (this.partitions.get(key) ?? []).filter(t => !lockedIds.has(t.id));
    if (remaining.length === 0) this.partitions.delete(key);
    else this.partitions.set(key, remaining);

    const matchAttemptId = uuidv4();
    const expiresAt = Date.now() + GroupMatchmaker.START_COUNTDOWN_MS;
    const playerCount = tickets.reduce((sum, t) => sum + t.players.length, 0);

    for (const t of tickets) {
      for (const p of t.players) {
        this.namespace.to(p.socketId).emit('matchmaking:starting', {
          groupCount: tickets.length,
          playerCount,
          expiresAt,
          waitMs: GroupMatchmaker.START_COUNTDOWN_MS,
        });
      }
    }

    const timer = setTimeout(() => {
      this.startingMatches.delete(matchAttemptId);
      this.finishMatch(key, game, tickets, config);
    }, GroupMatchmaker.START_COUNTDOWN_MS);

    this.startingMatches.set(matchAttemptId, { partitionKey: key, game, tickets, timer });
  }

  private finishMatch(key: string, game: string, matched: Ticket[], config: MatchConfig): void {
    const groups: MatchGroup[] = matched.map(t => ({ id: t.id, players: t.players, rating: 1, createdAt: t.createdAt }));
    // A table the game does not seat is stopped BEFORE anyone is told they were matched (no "matched" event, no tenant webhook for a match that
    // will never start). The players are told why, and are let go of, so none is left stuck in the queue. handOff below would refuse it too.
    if (this.refuseUnseatable(game, groups)) {
      for (const t of matched) for (const p of t.players) this.playerToPartition.delete(p.playerId);
      return;
    }

    for (const t of matched) {
      for (const p of t.players) {
        this.namespace.to(p.socketId).emit('matchmaking:matched', {
          groupId: t.id,
          groupCount: matched.length,
          playerCount: matched.reduce((sum, tk) => sum + tk.players.length, 0),
        });
        this.playerToPartition.delete(p.playerId);
        if (p.sessionId) {
          dispatchWebhook({
            sessionId: p.sessionId,
            game: game as GameType,
            event: 'matchmaking.matched',
            extra: { groupId: t.id, groupCount: matched.length },
          });
        }
      }
    }

    this.handOff(game, groups, config, { origin: 'queue' });
  }

  // ── Internal: Timers (auto-queue only, unchanged) ─────────────────

  private scheduleGroupCheck(key: string, game: string, config: MatchConfig): void {
    this.clearTimer(this.groupTimers, this.groupTimerExpiresAt, key);
    this.groupTimerExpiresAt.set(key, Date.now() + config.groupWaitMs);
    const timer = setTimeout(() => {
      this.groupTimers.delete(key);
      this.checkGroups(key, game, config);
    }, config.groupWaitMs);
    this.groupTimers.set(key, timer);
  }

  private checkGroups(key: string, game: string, config: MatchConfig): void {
    const tickets = this.partitions.get(key);
    if (!tickets || tickets.length === 0) return;

    const forming = tickets.filter(t => t.status === 'forming');
    if (forming.length === 0) return;

    const ready = forming.filter(t => t.players.length >= config.groupMinSize);
    const notReady = forming.filter(t => t.players.length < config.groupMinSize);

    ready.forEach(t => this.promoteTicket(key, game, t, config));

    if (notReady.length > 0) {
      this.scheduleGroupCheck(key, game, config);
      notReady.forEach(t => {
        const members = t.players.map(p => ({ playerId: p.playerId, username: p.username }));
        t.players.forEach(p => {
          this.namespace.to(p.socketId).emit('matchmaking:group_wait_extend', {
            playerId: p.playerId,
            groupSize: t.players.length,
            maxGroupSize: config.groupMaxSize,
            members,
            expiresAt: this.groupTimerExpiresAt.get(key),
            waitMs: config.groupWaitMs,
          });
        });
      });
    }
  }

  private scheduleLobbyCheck(key: string, game: string, config: MatchConfig): void {
    this.clearTimer(this.lobbyTimers, this.lobbyTimerExpiresAt, key);
    this.lobbyTimerExpiresAt.set(key, Date.now() + config.lobbyWaitMs);
    const timer = setTimeout(() => {
      this.lobbyTimers.delete(key);
      this.finalizeLobby(key, game, config);
    }, config.lobbyWaitMs);
    this.lobbyTimers.set(key, timer);
  }

  // ── Internal: Helpers ────────────────────────────────────────────

  private clearTimer(
    timerMap: Map<string, ReturnType<typeof setTimeout>>,
    expiresAtMap: Map<string, number>,
    key: string,
  ): void {
    const t = timerMap.get(key);
    if (t) { clearTimeout(t); timerMap.delete(key); }
    expiresAtMap.delete(key);
  }
}