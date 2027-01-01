import Eventbus from "../Eventbus";
import type { MatchConfig, MatchGroup } from "../gaas/types";

/**
 * REST → live-socket-process bridge for on-demand rebalancing of a
 * game's HOSTED pool. Needs a result back (the rebalanced teams).
 * Eventbus.dispatch() is fully synchronous (see Eventbus.ts — a plain
 * forEach over subscriber callbacks, no async gaps), so a subscriber
 * calling `callback(...)` synchronously means the REST route's `await`
 * on the wrapping Promise resolves on the very next microtask, not
 * after any real delay.
 */
export interface HostedRebalancePayload {
  game:     string;
  tenantId: string;
  config:   MatchConfig;
  callback: (result: MatchGroup[] | null) => void;
}

/**
 * 🏢 REST → live-socket-process bridge for hosted:submit_group, exposed
 * as an actual REST endpoint (POST /api/v1/matchmaking/hosted/submit-
 * group) because a real tenant's own backend server never holds a
 * socket connection at all — confirmed directly against a real
 * integration (beta-gamer.js: every call is a plain REST fetch, zero
 * sockets). Without this, hosted matchmaking was only reachable from a
 * live socket, which a REST-only tenant server genuinely cannot open.
 * playerIds get resolved server-side the same way the socket event
 * does — via GroupMatchmaker's connectedPlayers registry — this payload
 * only carries the ids, never a socketId a REST caller couldn't supply.
 */
export interface HostedSubmitGroupPayload {
  game:      string;
  tenantId:  string;
  config:    MatchConfig;
  playerIds: string[];
  callback:  (result: { groupId: string; playerCount: number } | null) => void;
}

/**
 * 🏢 Same REST bridge shape as HostedSubmitGroupPayload, for
 * hosted:start_match (POST /api/v1/matchmaking/hosted/start-match).
 */
export interface HostedStartMatchPayload {
  game:      string;
  tenantId:  string;
  config:    MatchConfig;
  groupIds:  string[];
  /** `null`: not enough of the given groups. `{ error }`: the groups are there but the game cannot start with them (e.g. chkobe cannot deal that many players). */
  callback:  (result: { groupCount: number } | { error: string; message: string } | null) => void;
}

/**
 * 🏢 REST bridge for GET /api/v1/matchmaking/hosted/pool — lets a
 * tenant server poll its own hosted pool (which tickets are currently
 * staged, how many players) instead of guessing blind. No mutation, no
 * side effect — a tenant like katik running its own timer/UI on top of
 * this needs a real way to check current state, not just fire-and-hope
 * submit-group/start-match calls.
 */
export interface HostedGetPoolPayload {
  game:      string;
  tenantId:  string;
  config:    MatchConfig;
  callback:  (result: MatchGroup[]) => void;
}

/**
 * 🏢 REST bridge for POST /api/v1/matchmaking/hosted/ticket — creates
 * an empty, forming hosted ticket a tenant can add players to over
 * multiple separate calls, unlike submit-group's one-shot shape.
 */
export interface HostedCreateTicketPayload {
  game:      string;
  tenantId:  string;
  config:    MatchConfig;
  callback:  (result: { ticketId: string } | null) => void;
}

/**
 * 🏢 REST bridge for POST /api/v1/matchmaking/hosted/ticket/[id]/players
 * — adds one specific, already-connected player to one specific
 * forming ticket, by id.
 */
export interface HostedAddPlayerPayload {
  game:      string;
  tenantId:  string;
  config:    MatchConfig;
  ticketId:  string;
  playerId:  string;
  callback:  (result: 'ok' | 'ticket_not_found' | 'not_connected' | 'busy' | 'full') => void;
}

/**
 * 🏢 REST bridge for POST /api/v1/matchmaking/hosted/ticket/[id]/promote
 * — explicitly moves a forming ticket to pooled, tenant-triggered only.
 */
export interface HostedPromoteTicketPayload {
  game:      string;
  tenantId:  string;
  config:    MatchConfig;
  ticketId:  string;
  callback:  (result: MatchGroup | null) => void;
}

const g = globalThis as any;
if (!g.__socketEventbus) g.__socketEventbus = new Eventbus();
const socketEventbus: Eventbus = g.__socketEventbus;

export default socketEventbus;