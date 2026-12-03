import { Namespace } from 'socket.io';
import { v4 as uuidv4 } from 'uuid';
import { MatchPlayer, MatchGroup, MatchConfig, GameType } from '../gaas/types';
import { dispatchWebhook } from '../gaas/events';

/**
 * A queued unit — a solo player or an already-formed group, moving
 * through forming → pooled → (removed, locked into a starting match).
 * Replaces the old FormingGroup/MatchGroup split: previously an object
 * literally moved between two different Maps depending on its stage,
 * which is exactly what made stage-transition bugs easy to introduce
 * (the whole earlier round of "promoted groups got locked/leaked"
 * fixes). Now a ticket stays in the SAME partition array for its whole
 * life and just changes its own `status` field — there's no second
 * place for it to have gone missing from or gotten duplicated into.
 */
interface Ticket {
  id: string;
  players: MatchPlayer[];
  status: 'forming' | 'pooled';
  createdAt: number;
  /** Reserved, unused. A real persistent-party feature (players who
   *  queue together repeatedly under one identity) would hang off this
   *  — not building that now, just not designing it out of the shape. */
  partyId?: string;
}

type OnMatchFound = (game: string, groups: MatchGroup[], config: MatchConfig) => void;

/**
 * REBUILT on real objects and a partitioned queue — prompted directly
 * by tracing three real, already-fixed bugs back to their actual root:
 * the previous version modeled "the queue" as a flat game-keyed Map of
 * loose player/group arrays, with no concept of a ticket's own identity
 * or a queue partitioned by anything other than which game it's for.
 * That shape is what made the backfill bug, the promoted-group-lock
 * bug, and the 3-player deadlock all possible in the first place — they
 * weren't three unrelated bugs, they were three symptoms of the same
 * missing structure.
 *
 * Two real, separate things changed:
 *
 * 1. Tickets, not loose arrays. One object per queued unit, carrying
 *    its own status, instead of two parallel Maps (formingGroups/
 *    groupPool) an object gets shuffled between.
 *
 * 2. The queue is partitioned by game + resolved MatchConfig, not just
 *    game. This closes a real, live gap: tenants can now request a
 *    custom matchConfig per session (team size, group counts, wait
 *    times — see resolveMatchConfig in shared/game-configs.ts). Before
 *    this change, two players joining the SAME game's queue under
 *    DIFFERENT matchConfigs (e.g. one session wants 3-player teams,
 *    another wants 6-player teams) could end up merged into the same
 *    forming group with no way to know whose rules actually applied —
 *    because the queue only ever knew "which game," never "which
 *    rules." Partitioning by a fingerprint of the config's matchmaking-
 *    relevant fields makes that structurally impossible now, not just
 *    something to remember to check.
 *
 * Hosted matchmaking (submitGroup/startMatch) is DELIBERATELY NOT part
 * of either of the above — it lives in its own completely separate
 * pool, untouched by ticket partitioning, backfill, or the starvation/
 * rebalance fallback. This also fixes a real, previously-flagged-but-
 * not-yet-fixed bug: hosted groups used to share the same pool as the
 * auto-queue path, meaning a tenant-submitted group COULD get swept
 * into a rebalance meant for the auto-queue system — explicitly wrong
 * ("hosted is meant for full control, should not do that there"). Now
 * it's fixed by construction: hosted groups are never in the same data
 * structure as auto-queue tickets, so there's no rebalance logic they
 * could ever be reached by.
 */
export class GroupMatchmaker {
  // ── Auto-queue: tickets, partitioned by game + resolved config ────

  private partitions = new Map<string, Ticket[]>();          // partitionKey -> tickets (any status)
  private playerToPartition = new Map<string, string>();     // playerId -> partitionKey, valid for the player's whole time in the system (forming, pooled, or locked into a starting countdown)
  private socketToPlayer = new Map<string, string>();        // socketId -> playerId

  private groupTimers = new Map<string, ReturnType<typeof setTimeout>>();       // keyed by partitionKey
  private groupTimerExpiresAt = new Map<string, number>();
  private lobbyTimers = new Map<string, ReturnType<typeof setTimeout>>();       // keyed by partitionKey
  private lobbyTimerExpiresAt = new Map<string, number>();

  // Locked-in matches waiting out their final start countdown.
  private startingMatches = new Map<string, { partitionKey: string; game: string; tickets: Ticket[]; timer: ReturnType<typeof setTimeout> }>();

  private static readonly START_COUNTDOWN_MS = 3_000;

  // ── Hosted matchmaking: fully separate, no auto-logic at all ──────

  private hostedPool = new Map<string, MatchGroup[]>();      // game -> groups, submitGroup/startMatch only

  constructor(
    private onMatchFound: OnMatchFound,
    private namespace: Namespace,
  ) {}

  // ── Partition key ───────────────────────────────────────────────

  /** Deterministic fingerprint of tenant + a config's matchmaking-
   *  relevant fields. Two sessions from the SAME tenant with identical
   *  rules land in the same partition (so they CAN match each other);
   *  a different tenant, or any difference in the rules, puts them in a
   *  different partition (so they structurally can't). Without the
   *  tenantId dimension — a real, live gap found after this class had
   *  already shipped — two different tenants' players could be matched
   *  into the same live game the moment their configs happened to
   *  resolve identically (e.g. both just using the platform default,
   *  unmodified). Fixed here, not by remembering to check it elsewhere:
   *  every downstream method only ever operates on this opaque key
   *  string, so isolating by tenant here is sufficient on its own. */
  private partitionKey(game: string, tenantId: string, config: MatchConfig): string {
    return `${game}::${tenantId}::${config.groupMinSize}-${config.groupMaxSize}-${config.groupWaitMs}-${config.minGroups}-${config.maxGroups}-${config.lobbyWaitMs}`;
  }

  /** Same tenant-isolation reasoning as partitionKey, for the
   *  completely separate hostedPool structure — a tenant's staged
   *  submitGroup() entries, and anything rebalanceHostedPool()/
   *  startMatch() do with them, must never be visible to or mixed with
   *  a different tenant's own staged groups. */
  private hostedKey(game: string, tenantId: string): string {
    return `${game}::${tenantId}`;
  }

  // ── Stage 1: Queue → Ticket ─────────────────────────────────────

  joinQueue(game: string, tenantId: string, player: MatchPlayer, config: MatchConfig, groupId?: string): void {
    const key = this.partitionKey(game, tenantId, config);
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

    // No joinable forming ticket — try backfilling an already-pooled
    // one that still has space. A pooled ticket is never locked out of
    // receiving new players just because it's pooled; only being
    // removed into a starting countdown closes it.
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

    // Nothing joinable anywhere — start a brand new forming ticket.
    const fresh: Ticket = { id: groupId || uuidv4(), players: [player], status: 'forming', createdAt: Date.now() };
    tickets.push(fresh);
    this.partitions.set(key, tickets);
    this.playerToPartition.set(player.playerId, key);
    this.socketToPlayer.set(player.socketId, player.playerId);
    if (!this.groupTimers.has(key)) this.scheduleGroupCheck(key, game, config);
    this.notifyGroupWait(key, fresh, config);
    if (fresh.players.length >= config.groupMaxSize) this.promoteTicket(key, game, fresh, config);
  }

  // ── Hosted matchmaking — fully separate pool, zero auto-logic ────

  /**
   * Skip queue — submit a pre-formed group. Purely staging: makes the
   * group visible via getPool() for a cherry-pick UI. Does NOT trigger
   * any matching, timing, backfill, or rebalance — hosted mode means
   * the tenant decides when and how a match actually starts, via an
   * explicit startMatch call, not by anything happening automatically
   * in the background.
   */
  submitGroup(game: string, tenantId: string, group: MatchGroup, config: MatchConfig): void {
    const key = this.hostedKey(game, tenantId);
    const pool = this.hostedPool.get(key) ?? [];
    pool.push(group);
    this.hostedPool.set(key, pool);
  }

  /** Start a match right now, exactly as specified — no wait, no
   *  starting countdown. The tenant already decided; this just
   *  executes it. */
  startMatch(game: string, tenantId: string, groups: MatchGroup[], config: MatchConfig): void {
    const key = this.hostedKey(game, tenantId);
    const pool = this.hostedPool.get(key) ?? [];
    const groupIds = new Set(groups.map(g => g.id));
    this.hostedPool.set(key, pool.filter(g => !groupIds.has(g.id)));
    this.onMatchFound(game, groups, config);
  }

  /** For a tenant's cherry-pick UI — hosted-only, deliberately never
   *  reaches into the auto-queue's ticket partitions. A tenant has no
   *  reason to see the auto-matching system's internal state, only
   *  what they themselves staged via submitGroup. */
  getPool(game: string, tenantId: string): MatchGroup[] {
    return this.hostedPool.get(this.hostedKey(game, tenantId)) ?? [];
  }

  // ── Connected-players registry ───────────────────────────────────

  /** playerId -> live connection info, independent of queue/pool/room
   *  status entirely. Exists specifically because a real tenant's own
   *  backend server never holds a socket connection itself — confirmed
   *  directly against a real tenant integration (beta-gamer.js: every
   *  call is a plain REST fetch, zero sockets). Only individual END-
   *  USER clients (browsers/apps, via the SDK) hold real socket
   *  connections. So "which socket does playerId X have right now" has
   *  to be resolved SERVER-SIDE, from something populated the instant
   *  ANY socket connects — it can never be supplied by a REST caller
   *  that was never in a position to know it. */
  private connectedPlayers = new Map<string, { socketId: string; username: string }>();

  /** 🔌 Call the moment a socket authenticates for this game — BEFORE
   *  they've joined any queue, room, or hosted group. Safe to call
   *  again later with an updated username (e.g. once matchmaking:join
   *  supplies a real display name) — just overwrites the entry. */
  registerConnection(playerId: string, socketId: string, username: string): void {
    this.connectedPlayers.set(playerId, { socketId, username });
  }

  /** 🔌 Call on that same socket's disconnect. */
  unregisterConnection(playerId: string): void {
    this.connectedPlayers.delete(playerId);
  }

  /** 📤 Used by hosted:submit_group (and its REST equivalent) to
   *  resolve a tenant-supplied playerId into a live socketId — returns
   *  undefined if that player genuinely isn't connected right now. */
  getConnectedPlayer(playerId: string): { socketId: string; username: string } | undefined {
    return this.connectedPlayers.get(playerId);
  }

  /**
   * On-demand rebalance of the CURRENT hosted pool — the exact same
   * algorithm the auto-queue's starvation fallback uses internally
   * (tryRebalance, below), now exposed as an explicit, tenant-triggered
   * action instead of something only the automatic timer path could
   * ever reach. A tenant staging odd-sized groups via submitGroup (say,
   * a solo player and a pair, needing 2 even teams) doesn't have to
   * write their own balancing logic — they can call this and get back
   * exactly what the internal fallback would have produced.
   *
   * Deliberately does NOT start a match — same "hosted means full
   * control" principle as everywhere else in this class. The tenant
   * still calls startMatch explicitly with whichever resulting teams
   * they actually want to use; this only proposes/applies a rebalanced
   * split of what's currently staged. Returns null if there genuinely
   * aren't enough total staged players to form minGroups valid teams —
   * that's not something rebalancing can fix, same as the auto-queue
   * case.
   */
  rebalanceHostedPool(game: string, tenantId: string, config: MatchConfig): MatchGroup[] | null {
    const key = this.hostedKey(game, tenantId);
    const pool = this.hostedPool.get(key) ?? [];
    // tryRebalance works in Tickets (the auto-queue's internal unit);
    // hostedPool stores plain MatchGroup[] (it was never part of the
    // ticket/ partition redesign — deliberately kept separate, see this
    // file's own top-of-class docstring). Thin adapter both ways rather
    // than duplicating the whole algorithm for a second shape.
    const asTickets: Ticket[] = pool.map(g => ({ id: g.id, players: g.players, status: 'pooled', createdAt: g.createdAt }));
    const result = this.tryRebalance(asTickets, config);
    if (!result) return null;

    const newPool: MatchGroup[] = result.leftover
      ? [{ id: result.leftover.id, players: result.leftover.players, rating: 1, createdAt: result.leftover.createdAt }]
      : [];
    this.hostedPool.set(key, newPool);

    return result.teams.map(t => ({ id: t.id, players: t.players, rating: 1, createdAt: t.createdAt }));
  }

  // ── Leave ────────────────────────────────────────────────────────

  /**
   * force is internal-only (leaveQueueBySocketId passes true) — an
   * explicit leave request is BLOCKED once a player's ticket is pooled
   * or locked into the starting countdown: a commitment made to
   * teammates shouldn't be casually reversible. A genuine socket
   * disconnect is different — force bypasses the block, since blocking
   * that would leave a permanently stuck, unfillable slot with no way
   * to ever recover it once the owning player is actually gone.
   */
  leaveQueue(game: string, playerId: string, options?: { force?: boolean }): void {
    const key = this.playerToPartition.get(playerId);
    if (!key) return; // not queued anywhere we're tracking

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

    // Not in partitions — check if locked into a starting countdown.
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

    // Forced, or genuinely not found anywhere — nothing left to remove
    // from (a starting countdown's tickets aren't mutated once locked
    // in; a disconnect during that window just means the room-level
    // disconnect handling takes over once the match actually starts),
    // but still clean up tracking.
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

  /**
   * Converts the flat MatchGroup[] from onMatchFound into the canonical
   * nested player-ID structure used by GameStateManager.setGroups and teams.ts.
   */
  toNestedGroups(groups: MatchGroup[]): string[][] {
    return groups.map(g => g.players.map(p => p.playerId));
  }

  // ── Internal: notifications ──────────────────────────────────────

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

  // ── Internal: promotion (forming → pooled, still open) ───────────

  private promoteTicket(key: string, game: string, ticket: Ticket, config: MatchConfig): void {
    ticket.status = 'pooled';
    this.notifyGrouped(key, game, ticket, config);
    this.checkLobbyReadiness(key, game, config);
  }

  // ── Internal: lobby readiness ─────────────────────────────────────

  /**
   * Single decision point for "should the lobby lock in now, later, or
   * not yet" — called after any change to a partition's pooled tickets.
   */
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

    // Starvation fallback: not enough DISTINCT teams yet, but enough
    // TOTAL players across the partition to eventually form minGroups
    // valid teams some other way. Without this, a lone oversized team
    // with no second team ever forming would wait forever — the lobby
    // timer would simply never start. See finalizeLobby/tryRebalance
    // for what happens when this timer actually fires.
    const totalPlayers = pooled.reduce((sum, t) => sum + t.players.length, 0);
    if (totalPlayers >= config.groupMinSize * config.minGroups && !this.lobbyTimers.has(key)) {
      this.scheduleLobbyCheck(key, game, config);
    }
  }

  /** lobbyTimer fired — lock in whatever currently qualifies. If that's
   *  still not enough distinct teams, try rebalancing the pool's
   *  players into valid-sized teams before giving up. */
  private finalizeLobby(key: string, game: string, config: MatchConfig): void {
    const tickets = this.partitions.get(key) ?? [];
    const pooled = tickets.filter(t => t.status === 'pooled');
    const qualifying = pooled.filter(t => t.players.length >= config.groupMinSize);

    if (qualifying.length >= config.minGroups) {
      const take = [...qualifying].sort((a, b) => a.createdAt - b.createdAt).slice(0, config.maxGroups);
      this.lockIn(key, game, take, config);
      return;
    }

    const result = this.tryRebalance(pooled, config);
    if (result) {
      const nonPooled = tickets.filter(t => t.status !== 'pooled');
      const next = result.leftover ? [...nonPooled, result.leftover] : nonPooled;
      if (next.length === 0) this.partitions.delete(key);
      else this.partitions.set(key, next);
      this.lockIn(key, game, result.teams, config);
    }
    // else: genuinely not enough total players yet — nothing to do,
    // keep waiting (self-heals: the next join re-triggers
    // checkLobbyReadiness, which re-arms a fresh timer if warranted).
  }

  /**
   * Splits everyone currently pooled into as many valid-sized teams as
   * possible — respects BOTH groupMinSize and groupMaxSize, round-robin
   * (a pool of 5 with groupMinSize:1 splits 3/2, not 4/1 from naive
   * chunking). Players beyond what fits in this match's capacity
   * (teamCount * groupMaxSize) are wrapped into a fresh leftover ticket
   * and left for the next cycle, not force-fit into an oversized team
   * and not lost. Returns null if there genuinely aren't enough total
   * players to form minGroups valid teams at all.
   */
  private tryRebalance(pooled: Ticket[], config: MatchConfig): { teams: Ticket[]; leftover: Ticket | null } | null {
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
    const teams: Ticket[] = buckets.map(players => ({ id: uuidv4(), players, status: 'pooled', createdAt: now }));
    const leftover: Ticket | null = leftoverPlayers.length > 0
      ? { id: uuidv4(), players: leftoverPlayers, status: 'pooled', createdAt: now }
      : null;

    return { teams, leftover };
  }

  /** Removes the given tickets from their partition (closing them to
   *  further joins) and starts the fixed-length "starting" countdown
   *  before onMatchFound actually fires. */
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

  /** Tail end of the countdown — announces the match, dispatches
   *  webhooks, cleans up tracking maps, then hands off to onMatchFound
   *  with the same MatchGroup[] shape every caller already expects
   *  (Ticket stays purely internal — it never crosses this boundary). */
  private finishMatch(key: string, game: string, matched: Ticket[], config: MatchConfig): void {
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

    const groups: MatchGroup[] = matched.map(t => ({ id: t.id, players: t.players, rating: 1, createdAt: t.createdAt }));
    this.onMatchFound(game, groups, config);
  }

  // ── Internal: Timers ─────────────────────────────────────────────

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