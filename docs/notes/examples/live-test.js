/**
 * Live test (my own copies on 2501 / 5501, the user's servers on 2500 / 5500 are not touched).
 *   Beta Gamer: real server, real sockets, real tic-tac-toe handlers, hosted Supabase of Beta Gamer.
 *   Katika    : real webhook route + controller + foreignMatch + bet code, hosted Supabase of Katika. NOT its sweeps.
 * One staked account (user 27), stake 100 XAF, always cleaned up (any bet left "placed" is refunded at the end).
 */
const K = 'C:/Users/Ado Daniel NJ/Documents/GitHub/katika-server';
const B = 'C:/Users/Ado Daniel NJ/Documents/GitHub/bhetagamer-api';
process.env.BETA_GAMER_API_URL = 'http://localhost:2501'; // must be set before beta-gamer.js loads
require(`${K}/node_modules/dotenv`).config({ path: `${K}/.env`, quiet: true });
const express = require(`${K}/node_modules/express`);
const { io: connect } = require(`${B}/node_modules/socket.io-client`);
const { supabaseAdmin: sb } = require(`${K}/src/config/supabase`);
const bg = require(`${K}/src/services/beta-gamer`);
const betService = require(`${K}/src/services/bet-service`);
const betsService = require(`${K}/src/services/betsService`);
const webhookRoutes = require(`${K}/src/routes/webhooksRoutes`);

const USER = 27, STAKE = 100, GAME = process.env.GAME || 'tictactoe';
const CONF = { groupMinSize: 1, groupMaxSize: 1, minGroups: 2, maxGroups: 2 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);
const hooks = [];
const sockets = [];
const bets = [];

async function balance() { const { data } = await sb.from('wallet').select('balance').eq('user_id', USER).single(); return Number(data.balance); }
async function betRow(id) { const { data } = await sb.from('bets').select('bet_id,status,result,meta_data').eq('bet_id', id).single(); return data; }

class Player {
  constructor(id, token) {
    this.id = id; this.log = [];
    this.socket = connect(`http://localhost:2501/${GAME}`, { path: '/socket/io', auth: { token }, transports: ['websocket'], reconnection: false });
    this.socket.onAny((e, p) => this.log.push({ e, p, t: Date.now() }));
    sockets.push(this.socket);
  }
  ready() { return new Promise((res, rej) => { this.socket.on('connect', res); this.socket.on('connect_error', rej); }); }
  async wait(event, ms = 10000) {
    const t0 = Date.now();
    for (;;) { const hit = this.log.find((m) => m.e === event); if (hit) return hit.p; if (Date.now() - t0 > ms) return null; await sleep(25); }
  }
  has(event) { return this.log.some((m) => m.e === event); }
}

async function session(id, name) {
  const s = await bg.createSession(GAME, [{ id, displayName: name }], 'hosted', 'live');
  return { sessionId: s.sessionId, token: s.sessionToken };
}

async function stakedPlayer() {
  const bet = await betService.holdStake(USER, STAKE, 'XAF', GAME);
  bets.push(bet.bet_id);
  const s = await session(String(USER), 'danybeloved');
  await betService.linkBetToSession(bet.bet_id, s.sessionId, String(USER));
  const ticketId = await bg.createHostedTicket(GAME, CONF); // the ticket Katika makes for this player
  await betService.linkBetToTicket(bet.bet_id, ticketId);   // …and remembers on the bet (what the tracker now does)
  const p = new Player(String(USER), s.token); await p.ready();
  return { betId: bet.bet_id, ticketId, session: s, p };
}

async function scenarioOurs(tag) {
  log(`\n=== ${tag}: a match Katika starts itself from its own tickets ===`);
  const b0 = await balance();
  const a = await stakedPlayer();
  const gid = `guest-${Date.now()}`;
  const gs = await session(gid, 'Guest');
  const g = new Player(gid, gs.token); await g.ready();
  const guestTicket = await bg.createHostedTicket(GAME, CONF);
  // what the tracker does: add each player to their own ticket, promote, start
  log('add', await bg.addPlayerToTicket(GAME, a.ticketId, a.p.id, CONF), await bg.addPlayerToTicket(GAME, guestTicket, g.id, CONF));
  await bg.promoteTicket(GAME, a.ticketId, CONF); await bg.promoteTicket(GAME, guestTicket, CONF);
  await bg.startHostedMatch(GAME, [a.ticketId, guestTicket], CONF);
  const started = await a.p.wait('game:started');
  log('game:started for the staked player:', !!started, 'room', started?.roomId);
  await sleep(3500); // time for match.started to reach Katika and for any abort to come back
  const row = await betRow(a.betId);
  log('match.started webhooks seen by Katika:', hooks.filter((h) => h.event === 'match.started').map((h) => ({ origin: h.data.origin, initiatedBy: h.data.initiatedBy ?? null })));
  log('after 3.5 s: bet status =', row.status, '| foreign_start recorded =', !!row.meta_data.foreign_start, '| game:over received =', a.p.has('game:over'));
  const ours = row.status === 'placed' && !row.meta_data.foreign_start && !a.p.has('game:over');
  log(ours ? 'RESULT: left alone, as it should be' : 'RESULT: WRONG, our own match was touched');
  // clean up: stop the match ourselves (same route Katika uses), which refunds the stake
  await bg.abortMatch(started.roomId, 'live_test_cleanup');
  await sleep(2500);
  const done = await betRow(a.betId);
  log('cleanup: bet', done.status, '| wallet back to start =', (await balance()) === b0);
  return ours;
}

async function scenarioForeign(tag) {
  log(`\n=== ${tag}: someone else starts a match with our staked player (hosted socket events) ===`);
  const b0 = await balance();
  const a = await stakedPlayer(); // staked, ticket made and linked, but NOT yet added to it (the short window the tracker leaves)
  log('stake held: wallet', b0, '->', await balance(), '| bet', a.betId, 'ticket (ours)', a.ticketId);
  const gid = `guest-${Date.now()}`;
  const gs = await session(gid, 'Guest');
  const g = new Player(gid, gs.token); await g.ready();
  const cid = `starter-${Date.now()}`;
  const cs = await session(cid, 'Starter');
  const c = new Player(cid, cs.token); await c.ready();

  const groupIds = [];
  for (const target of [a.p.id, g.id]) {
    c.log.length = 0;
    c.socket.emit('hosted:submit_group', { playerIds: [target] });
    const r = await c.wait('hosted:group_submitted', 4000);
    if (!r) { log('submit failed', c.log); break; }
    groupIds.push(r.groupId);
  }
  log('the starter (not in the match) built groups', groupIds.length, '- ours was not used:', !groupIds.includes(a.ticketId));
  c.socket.emit('hosted:start_match', { groupIds });
  const started = await a.p.wait('game:started', 6000);
  log('staked player got game:started:', !!started, 'room', started?.roomId, '(the match really began)');

  const over = await a.p.wait('game:over', 12000);
  log('staked player got game:over:', over ? JSON.stringify({ reason: over.reason, abortReason: over.abortReason, winner: over.winner ?? null }) : 'NO');
  log('guest   got game:over:', JSON.stringify((await g.wait('game:over', 5000)) ?? 'NO'));
  await sleep(2500); // the refund runs when game.ended reaches Katika
  const row = await betRow(a.betId);
  const f = row.meta_data.foreign_start;
  log('bet status =', row.status, '| result =', row.result);
  log('what Katika recorded:', JSON.stringify(f ? { origin: f.origin, initiated_by: f.initiated_by, abort_reason: f.abort_reason, players: f.players.map((p) => p.id) } : null));
  log('history label:', row.meta_data.match?.kind, '/', row.meta_data.match?.reason_label);
  const b1 = await balance();
  log('wallet:', b0, '->', b1, b1 === b0 ? '(fully refunded)' : '(NOT back to start)');
  const ok = !!started && over?.reason === 'cancelled' && row.status === 'cancelled' && b1 === b0 && f?.origin === 'hosted_socket' && f.initiated_by?.playerId === c.id;
  log(ok ? 'RESULT: foreign start detected, stopped and refunded' : 'RESULT: DID NOT WORK AS EXPECTED');
  return ok;
}

(async () => {
  // Katika side: only the real webhook route, with a tap that records what arrives.
  const app = express();
  app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf.toString(); } }));
  app.use((req, _res, next) => { if (req.body?.event) hooks.push(req.body); next(); });
  app.use('/api/webhooks', webhookRoutes);
  const server = app.listen(5501);
  log('Katika webhook handler on :5501; Beta Gamer expected on :2501; balance start =', await balance());
  let results = {};
  try {
    results.ours = await scenarioOurs('A');
    results.foreign = await scenarioForeign('B');
  } catch (err) {
    log('TEST ERROR:', err.message);
  } finally {
    // Whatever happened, no stake of mine stays held.
    for (const id of bets) {
      const r = await betRow(id);
      if (r.status === 'placed') { try { await betsService.cancelBet(id); log('cleanup refund of bet', id); } catch (e) { log('cleanup failed for bet', id, e.message); } }
    }
    log('\nwebhook events Katika received:', JSON.stringify(hooks.map((h) => h.event)));
    log('final balance =', await balance(), '| bets made:', bets.join(','), '| results', JSON.stringify(results));
    sockets.forEach((s) => s.disconnect());
    server.close();
    setTimeout(() => process.exit(0), 300);
  }
})();
