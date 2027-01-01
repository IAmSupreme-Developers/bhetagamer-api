/**
 * LIVE RUN on the REAL Supabase databases (the game server's and Katika's). Every game, the tables each one seats, a match played to a resignation, the
 * webhooks into Katika's real route, security probes (REST, sockets, junk at every event, forged signatures), then a check of what landed in the
 * database and the removal of exactly those rows. Written and first run on 1 Jan 2027; it found a crash (one null message shut the whole server down).
 *
 * HOW (your servers on 2500 / 5500 are never touched):
 *   1. Next 16 locks the .next folder, so a second server cannot run inside the repo. Copy the repo to a temp folder WITHOUT node_modules/.next/.git, make
 *      node_modules a junction to the real one, and in the COPY's next.config.ts add  turbopack: { root: 'C:/Users/<you>' }  (Turbopack will not follow
 *      the junction otherwise). Copy .env into the copy. Delete the copy when done: remove the junction first with  cmd /c rmdir <copy>\node_modules
 *      (PowerShell 5.1 Remove-Item -Recurse follows a junction and would delete the real node_modules).
 *   2. In the copy:  PORT=2501 WEBHOOK_URL=http://localhost:5501/api/webhooks/beta-gamer NODE_ENV=development npx tsx --env-file .env server.ts
 *   3. node docs/notes/examples/live-run.js        (ONLY=security, ONLY=chkobe, ONLY=1v1, ONLY=ludo pick a part; KEEP=1 deletes nothing)
 *
 * RULES: plain test players, no stake, nothing played to a winner (a match ends by a resignation between two test players, or by an abort). Every session is
 * kept in a ledger by id; the clean-up deletes only those ids and then proves none is left. Katika's tables are counted before and after.
 * The paths below are for the owner's machine (katika-server and this repo side by side); change K and B elsewhere.
 */
const fs = require('fs');
const K = 'C:/Users/Ado Daniel NJ/Documents/GitHub/katika-server';
const B = 'C:/Users/Ado Daniel NJ/Documents/GitHub/bhetagamer-api';
const OUT = require('os').tmpdir(); // the ledger of the sessions this run made is written here
process.env.BETA_GAMER_API_URL = 'http://localhost:2501'; // before beta-gamer.js loads
const dotenv = require(`${K}/node_modules/dotenv`);
dotenv.config({ path: `${K}/.env`, quiet: true });
const bgEnv = dotenv.parse(fs.readFileSync(`${B}/.env`));
const express = require(`${K}/node_modules/express`);
const { io: connect } = require(`${B}/node_modules/socket.io-client`);
const { createClient } = require(`${B}/node_modules/@supabase/supabase-js`);
const bg = require(`${K}/src/services/beta-gamer`);
const webhookRoutes = require(`${K}/src/routes/webhooksRoutes`);

const bgdb = createClient(bgEnv.NEXT_PUBLIC_SUPABASE_URL, bgEnv.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const BASE = 'http://localhost:2501';
const RUN = 'lv' + Date.now().toString(36);
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
const { supabaseAdmin: kb } = require(`${K}/src/config/supabase`);
const KTABLES = ['bets', 'notifications', 'player_ratings', 'rating_changes', 'match_reports', 'wallet_ledger_entries', 'bet_settlements', 'bet_flags'];
async function katikaCounts() { const out = {}; for (const t of KTABLES) { const { count, error } = await kb.from(t).select('*', { count: 'exact', head: true }); out[t] = error ? 'ERR ' + error.message : count; } return out; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const ledger = []; // { game, sessionId }
const hooks = [];
const sockets = [];
const logf = (...a) => console.log(...a);
function check(name, cond, detail) {
  results.push({ name, ok: !!cond });
  logf(`${cond ? '  PASS' : '  FAIL'}  ${name}${!cond && detail !== undefined ? '  -> ' + String(detail).slice(0, 220) : ''}`);
}
async function waitFor(fn, ms = 8000) { const t = Date.now(); while (!fn() && Date.now() - t < ms) await sleep(40); return !!fn(); }

class Player {
  constructor(game, id, token, sessionId) {
    this.game = game; this.id = id; this.sessionId = sessionId; this.log = []; this.errors = [];
    this.socket = connect(`${BASE}/${game}`, { path: '/socket/io', auth: { token }, transports: ['websocket'], reconnection: false });
    this.socket.onAny((e, p) => this.log.push({ e, p, t: Date.now() }));
    sockets.push(this.socket);
  }
  ready() { return new Promise((res, rej) => { this.socket.on('connect', res); this.socket.on('connect_error', rej); }); }
  async wait(event, ms = 8000) { const t0 = Date.now(); for (;;) { const hit = this.log.find((m) => m.e === event); if (hit) return hit.p; if (Date.now() - t0 > ms) return null; await sleep(30); } }
  has(event) { return this.log.some((m) => m.e === event); }
  all(event) { return this.log.filter((m) => m.e === event).map((m) => m.p); }
}

let n = 0;
async function mk(game, name, opts) {
  const id = `${RUN}-${name}${++n}`;
  const s = await bg.createSession(game, [{ id, displayName: id }], 'hosted', 'live', opts || {});
  ledger.push({ game, sessionId: s.sessionId });
  fs.writeFileSync(`${OUT}/live-ledger.json`, JSON.stringify({ RUN, ledger }, null, 1));
  const p = new Player(game, id, s.sessionToken, s.sessionId);
  await p.ready();
  return p;
}
const confOf = (groups, size = 1) => ({ groupMinSize: 1, groupMaxSize: size, minGroups: 2, maxGroups: groups });
async function solos(game, count, conf, opts) {
  const ps = [], tickets = [];
  for (let i = 0; i < count; i++) {
    const p = await mk(game, 'p', opts);
    const t = await bg.createHostedTicket(game, conf);
    await bg.addPlayerToTicket(game, t, p.id, conf);
    await bg.promoteTicket(game, t, conf);
    ps.push(p); tickets.push(t);
  }
  return { ps, tickets };
}
const errOf = (fn) => fn().then(() => null, (e) => String(e.message));

// ───────────────────────────── A. the games that seat two sides of one ─────────────────────────────
async function oneVsOne(G) {
  logf(`\n--- ${G}`);
  const conf = confOf(2);
  // three sides
  { const { ps, tickets } = await solos(G, 3, conf);
    const err = await errOf(() => bg.startHostedMatch(G, tickets, conf));
    check(`${G}: three sides are refused at the route (422 table_not_supported)`, err && /422/.test(err) && /table_not_supported/.test(err), err);
    await sleep(400);
    check(`${G}: nobody was started by the refused table`, ps.every((p) => !p.has('game:started')));
  }
  // a team
  { const a = await mk(G, 'tm'); const b = await mk(G, 'tm');
    const teamConf = confOf(2, 2);
    const t = await bg.createHostedTicket(G, teamConf);
    const r1 = await errOf(() => bg.addPlayerToTicket(G, t, a.id, teamConf));
    const r2 = await errOf(() => bg.addPlayerToTicket(G, t, b.id, teamConf));
    check(`${G}: a team cannot be built (the second player is refused, even asking for a group of 2)`, r1 === null && r2 !== null, r2);
  }
  // a normal 1v1, ended by a resignation
  { const { ps, tickets } = await solos(G, 2, conf);
    const [x, y] = ps;
    const started = await errOf(() => bg.startHostedMatch(G, tickets, conf));
    check(`${G}: a normal 1v1 starts`, started === null, started);
    const sx = await x.wait('game:started'), sy = await y.wait('game:started');
    check(`${G}: both players are told it started, in the same room`, sx && sy && sx.roomId === sy.roomId);
    if (sx) {
      y.socket.emit('game:resign', { roomId: sx.roomId, playerId: y.id });
      const over = await x.wait('game:over', 8000);
      check(`${G}: the other player is told the game is over when one resigns`, !!over, JSON.stringify(over));
      const got = await waitFor(() => hooks.some((h) => h.event === 'game.ended' && [h.data.sessionId, ...(h.data.sessionIds || [])].includes(x.sessionId)), 9000);
      check(`${G}: the game.ended webhook reached Katika's handler`, got);
    }
  }
}

// ───────────────────────────── B. chkobe ─────────────────────────────
async function chkobe() {
  const G = 'chkobe';
  logf(`\n--- ${G}`);
  for (const count of [2, 3, 4, 8]) {
    const conf = confOf(count);
    const { ps, tickets } = await solos(G, count, conf);
    const err = await errOf(() => bg.startHostedMatch(G, tickets, conf));
    check(`chkobe: a table of ${count} single players starts`, err === null, err);
    const starts = await Promise.all(ps.map((p) => p.wait('game:started')));
    check(`chkobe ${count} players: every one dealt 6 cards, and the rules they are sent say 6`, starts.every((s) => s && s.hand && s.hand.length === 6 && s.rules && s.rules.initialHandSize === 6), JSON.stringify(starts.map((s) => s && s.hand && s.hand.length)));
    if (starts[0]) await bg.abortMatch(starts[0].roomId, 'live_run_cleanup').catch((e) => logf('   (abort:', String(e.message).slice(0, 80), ')'));
  }
  { const { ps, tickets } = await solos(G, 3, confOf(3), { gameRules: { initialHandSize: 3 } });
    const err = await errOf(() => bg.startHostedMatch(G, tickets, confOf(3)));
    const starts = await Promise.all(ps.map((p) => p.wait('game:started')));
    check(`chkobe: a tenant asking for a hand of 3 gets 3 (over the real REST route and sockets)`, err === null && starts.every((s) => s && s.hand.length === 3 && s.rules.initialHandSize === 3), err || JSON.stringify(starts.map((s) => s && s.hand.length)));
    if (starts[0]) await bg.abortMatch(starts[0].roomId, 'live_run_cleanup').catch(() => {});
  }
  { const { ps, tickets } = await solos(G, 2, confOf(2), { gameRules: { initialHandSize: 9 } });
    await bg.startHostedMatch(G, tickets, confOf(2)).catch(() => {});
    const starts = await Promise.all(ps.map((p) => p.wait('game:started')));
    check(`chkobe: a tenant asking for 9 cards is brought back to 6`, starts.every((s) => s && s.hand.length === 6 && s.rules.initialHandSize === 6), JSON.stringify(starts.map((s) => s && s.hand.length)));
    if (starts[0]) await bg.abortMatch(starts[0].roomId, 'live_run_cleanup').catch(() => {});
  }
  { const { ps, tickets } = await solos(G, 9, confOf(8));
    const err = await errOf(() => bg.startHostedMatch(G, tickets, confOf(8)));
    check(`chkobe: nine sides are refused (422)`, err && /422/.test(err), err);
    await sleep(300);
    check(`chkobe: and nobody is started`, ps.every((p) => !p.has('game:started')));
  }
  { const a = await mk(G, 'tm'); const b = await mk(G, 'tm'); const tc = confOf(2, 2);
    const t = await bg.createHostedTicket(G, tc);
    const r1 = await errOf(() => bg.addPlayerToTicket(G, t, a.id, tc)); const r2 = await errOf(() => bg.addPlayerToTicket(G, t, b.id, tc));
    check(`chkobe: a team of two is refused (one player to a group)`, r1 === null && r2 !== null, r2);
  }
}

// ───────────────────────────── C. ludo ─────────────────────────────
async function ludo() {
  const G = 'ludo';
  logf(`\n--- ${G}`);
  for (const count of [2, 3, 4]) {
    const conf = confOf(count);
    const { ps, tickets } = await solos(G, count, conf);
    const err = await errOf(() => bg.startHostedMatch(G, tickets, conf));
    const starts = await Promise.all(ps.map((p) => p.wait('game:started')));
    check(`ludo: a table of ${count} starts and every player is told`, err === null && starts.every(Boolean), err);
    if (starts[0]) await bg.abortMatch(starts[0].roomId, 'live_run_cleanup').catch(() => {});
  }
  { const { ps, tickets } = await solos(G, 5, confOf(4));
    const err = await errOf(() => bg.startHostedMatch(G, tickets, confOf(4)));
    check(`ludo: five sides are refused (422): four colours`, err && /422/.test(err), err);
    await sleep(300);
    check(`ludo: and nobody is started`, ps.every((p) => !p.has('game:started')));
  }
}

// ───────────────────────────── D. security probes on the real stack ─────────────────────────────
const KEY = bgEnv.GAAS_API_KEY;
const rest = (method, path, { key = KEY, body, raw } = {}) =>
  fetch(BASE + path, { method, headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), 'content-type': 'application/json' }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) })
    .then(async (r) => ({ status: r.status, text: (await r.text()).slice(0, 300) }), (e) => ({ status: 0, text: String(e.message) }));
const alive = async () => (await rest('GET', '/v1/sessions/00000000-0000-4000-8000-000000000000?game=chess')).status;

async function security() {
  logf('\n--- security');
  const noKey = await rest('POST', '/v1/sessions', { key: null, body: { game: 'chess' } });
  check('REST: no API key is a 401', noKey.status === 401, noKey.status);
  const badKey = await rest('POST', '/v1/sessions', { key: 'bg_live_' + 'f'.repeat(48), body: { game: 'chess' } });
  check('REST: a wrong API key is a 401', badKey.status === 401, badKey.status);
  const shortKey = await rest('POST', '/v1/sessions', { key: 'x', body: {} });
  check('REST: a key of one character is a 401, not a crash', shortKey.status === 401, shortKey.status);
  for (const g of ['../../etc/passwd', '__proto__', 'constructor', 'chess;drop table x', 'a'.repeat(5000), '%00', 'CHESS', '']) {
    const r = await rest('GET', `/v1/matchmaking/hosted/pool?game=${encodeURIComponent(g)}`);
    check(`REST: a strange game name (${JSON.stringify(g).slice(0, 24)}) is a 4xx, never a 5xx`, r.status >= 400 && r.status < 500, `${r.status} ${r.text.slice(0, 80)}`);
  }
  for (const [name, init] of [['invalid JSON', { raw: '{"game":' }], ['an array', { body: [1, 2, 3] }], ['null', { raw: 'null' }], ['a string', { raw: '"hello"' }],
    ['deeply nested', { raw: '['.repeat(20000) + ']'.repeat(20000) }], ['a 6 MB body', { raw: JSON.stringify({ game: 'chess', junk: 'x'.repeat(6 * 1024 * 1024) }) }],
    ['prototype pollution', { raw: '{"game":"chess","__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}' }]]) {
    const r = await rest('POST', '/v1/sessions', init);
    check(`REST: a body that is ${name} is a 4xx, never a 5xx`, r.status >= 400 && r.status < 500, `${r.status} ${r.text.slice(0, 100)}`);
  }
  check('the server answers normally after all that (not crashed, not stuck)', [404, 400, 401].includes(await alive()), await alive());
  const polluted = await rest('GET', '/v1/sessions/x?game=chess');
  check('and nothing was polluted in the server process (a fresh object has no "polluted")', !/polluted/.test(polluted.text));

  // sockets: who may connect
  const tryConnect = (ns, token) => new Promise((res) => {
    const s = connect(`${BASE}/${ns}`, { path: '/socket/io', auth: token === undefined ? {} : { token }, transports: ['websocket'], reconnection: false });
    sockets.push(s);
    const t = setTimeout(() => res('connected'), 3000);
    s.on('connect_error', (e) => { clearTimeout(t); res('refused: ' + e.message); });
    s.on('connect', () => { clearTimeout(t); res('connected'); });
  });
  for (const [label, tok] of [['no token', undefined], ['an empty token', ''], ['a garbage token', 'not.a.token'], ['a token-shaped forgery', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.AAAA'], ['an "alg none" token', 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4IiwicGxheWVySWQiOiJ4In0.']]) {
    const r = await tryConnect('chess', tok);
    check(`socket: ${label} is refused`, /^refused/.test(r), r);
  }
  // a valid token for one game on another game's namespace
  const ttt = await mk('tictactoe', 'sec');
  const cross = await tryConnect('chess', ttt.socket.auth.token);
  check('socket: a tictactoe token is refused on the chess namespace', /^refused/.test(cross), cross);

  // another match's player cannot act in my match
  { const a = await solos('tictactoe', 2, confOf(2)); const c = await solos('tictactoe', 2, confOf(2));
    await bg.startHostedMatch('tictactoe', a.tickets, confOf(2)); await bg.startHostedMatch('tictactoe', c.tickets, confOf(2));
    const sa = await a.ps[0].wait('game:started'); const sc = await c.ps[0].wait('game:started');
    if (sa && sc) {
      c.ps[0].socket.emit('game:resign', { roomId: sa.roomId, playerId: a.ps[1].id });
      c.ps[0].socket.emit('game:resign', { roomId: sa.roomId, playerId: c.ps[0].id });
      await sleep(1500);
      check('socket: a player of another match cannot resign someone else\'s match (forged roomId and playerId)', !a.ps[0].has('game:over') && !a.ps[1].has('game:over'), 'the victim match ended');
      await bg.abortMatch(sa.roomId, 'live_run_cleanup').catch(() => {}); await bg.abortMatch(sc.roomId, 'live_run_cleanup').catch(() => {});
    } else check('socket: two tictactoe matches for the forgery probe', false, 'did not start');
  }

  // junk at every event name the server listens to
  const srcs = ['tictactoe', 'connect4', 'checkers', 'chess', 'pool', 'archery', 'chkobe', 'ludo'];
  const eventNames = new Set();
  for (const g of srcs) {
    const dir = `${B}/src/lib/games/${g}`;
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(`${d}/${e.name}`) : /\.ts$/.test(e.name) ? [`${d}/${e.name}`] : []);
    for (const f of walk(dir)) for (const m of fs.readFileSync(f, 'utf8').matchAll(/socket\.on\(\s*['"]([a-zA-Z0-9_:.-]+)['"]/g)) eventNames.add(m[1]);
  }
  for (const m of fs.readFileSync(`${B}/src/lib/games/shared/multi/socket-base.ts`, 'utf8').matchAll(/socket\.on\(\s*['"]([a-zA-Z0-9_:.-]+)['"]/g)) eventNames.add(m[1]);
  const skip = /^(disconnect|disconnecting|connect|error)$/;
  const names = [...eventNames].filter((e) => !skip.test(e));
  const junk = [null, undefined, 0, -1, 1e308, NaN, 'x', 'x'.repeat(200000), [], [[]], {}, { roomId: { $ne: 1 } }, { roomId: [1, 2], playerId: { toString: 1 } }, JSON.parse('{"__proto__":{"x":1},"roomId":"nope","playerId":"nope"}'), { roomId: 'nope', playerId: 'nope', position: 'a', column: -1, row: 1e9, from: null, to: [], move: { from: 1 } }];
  let sent = 0;
  for (const g of srcs) {
    const p = await mk(g, 'fz');
    for (const ev of names) for (const j of junk) { try { p.socket.emit(ev, j); sent++; } catch { /* a client-side refusal */ } }
    await sleep(500);
    p.socket.disconnect();
  }
  logf(`   fuzz: ${names.length} event names x ${junk.length} payloads x ${srcs.length} games = ${sent} emits`);
  await sleep(1500);
  check('the server still answers after the junk at every event', [404, 400, 401].includes(await alive()), await alive());

  // Katika's webhook route (the real controller, Katika's own code)
  const hookUrl = 'http://127.0.0.1:5501/api/webhooks/beta-gamer';
  const post = (url, headers, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, text: (await r.text()).slice(0, 120) }), (e) => ({ status: 0, text: String(e.message) }));
  for (const [label, sig] of [['no signature', undefined], ['a wrong signature of the right length', 'sha256=' + '0'.repeat(64)], ['a signature of the wrong length', 'abc'], ['a 5000 character signature', 'x'.repeat(5000)]]) {
    const r = await post(hookUrl, sig === undefined ? {} : { 'x-betagamer-signature': sig }, { event: 'game.ended', data: { sessionId: 'forged' } });
    check(`Katika webhook: ${label} is a 401 (and not a 500 with a stack trace)`, r.status === 401 && !/RangeError|\.js:\d+/.test(r.text), `${r.status} ${r.text}`);
  }
}

// ───────────────────────────── E. what landed in the database, then clearing it ─────────────────────────────
const TABLE = (g) => `sessions_${g.replace(/-/g, '_')}`;
async function database() {
  logf('\n--- the game server\'s real database (my sessions only, by id)');
  const ids = [...new Set(ledger.map((l) => l.sessionId))];
  const byGame = {};
  for (const l of ledger) (byGame[l.game] ||= []).push(l.sessionId);
  const chunks = (arr) => Array.from({ length: Math.ceil(arr.length / 80) }, (_, i) => arr.slice(i * 80, i * 80 + 80));
  const count = async (table, col, list) => { let total = 0; const extra = {}; for (const c of chunks(list)) { const q = await bgdb.from(table).select(table === 'webhook_deliveries' ? 'session_id, status' : col).in(col, c); if (q.error) return { error: q.error.message }; total += q.data.length; for (const r of q.data) if (r.status) extra[r.status] = (extra[r.status] || 0) + 1; } return { total, extra }; };
  const before = {};
  for (const [g, list] of Object.entries(byGame)) before[TABLE(g)] = await count(TABLE(g), 'id', list);
  before.webhook_deliveries = await count('webhook_deliveries', 'session_id', ids);
  before.usage_events = await count('usage_events', 'session_id', ids);
  before.game_records = await count('game_records', 'session_id', ids);
  for (const [t, v] of Object.entries(before)) logf(`   ${t.padEnd(24)} ${v.error ? 'ERROR ' + v.error : v.total + ' row(s) ' + JSON.stringify(v.extra)}`);
  check('every session I made is in its game\'s table in the real database', Object.entries(byGame).every(([g, list]) => before[TABLE(g)].total === new Set(list).size), JSON.stringify(Object.fromEntries(Object.entries(byGame).map(([g, l]) => [g, [new Set(l).size, before[TABLE(g)].total]]))));
  check('webhook deliveries were logged for them', before.webhook_deliveries.total > 0, JSON.stringify(before.webhook_deliveries));
  check('usage was metered for them', before.usage_events.total > 0, JSON.stringify(before.usage_events));
  const failed = (before.webhook_deliveries.extra || {}).failed || 0;
  check('no webhook delivery is marked failed', failed === 0, `${failed} failed`);

  logf('\n--- clearing exactly those rows');
  const CLEAN = process.env.KEEP === '1' ? false : true;
  if (!CLEAN) { logf('   (KEEP=1: nothing deleted)'); return; }
  const del = async (table, col, list) => { for (const c of chunks(list)) { const r = await bgdb.from(table).delete().in(col, c); if (r.error) return r.error.message; } return null; };
  for (const [g, list] of Object.entries(byGame)) { const e = await del(TABLE(g), 'id', list); if (e) logf(`   ! ${TABLE(g)}: ${e}`); }
  for (const [t, col] of [['webhook_deliveries', 'session_id'], ['usage_events', 'session_id'], ['game_records', 'session_id']]) { const e = await del(t, col, ids); if (e) logf(`   ! ${t}: ${e}`); }
  const after = {};
  for (const [g, list] of Object.entries(byGame)) after[TABLE(g)] = await count(TABLE(g), 'id', list);
  after.webhook_deliveries = await count('webhook_deliveries', 'session_id', ids);
  after.usage_events = await count('usage_events', 'session_id', ids);
  after.game_records = await count('game_records', 'session_id', ids);
  check('after clearing, none of my rows is left in any table', Object.values(after).every((v) => v.total === 0), JSON.stringify(after));
}

(async () => {
  const app = express();
  app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf.toString(); } }));
  app.use((req, _res, next) => { if (req.body && req.body.event) hooks.push(req.body); next(); });
  app.use('/api/webhooks', webhookRoutes);
  const server = app.listen(5501);
  logf(`run ${RUN}: Beta Gamer copy on :2501, Katika's real webhook route on :5501, real databases. Players are plain test players (no stake, no winner).`);
  const kBefore = await katikaCounts();
  logf('Katika tables before:', JSON.stringify(kBefore));
  const want = (k) => ONLY.length === 0 || ONLY.includes(k);
  try {
    if (want('1v1')) for (const g of ['tictactoe', 'connect4', 'checkers', 'chess', 'pool', 'archery']) { try { await oneVsOne(g); } catch (e) { check(`${g}: the scenario ran to the end`, false, e.stack || e.message); } }
    if (want('chkobe')) { try { await chkobe(); } catch (e) { check('chkobe: the scenario ran to the end', false, e.stack || e.message); } }
    if (want('ludo')) { try { await ludo(); } catch (e) { check('ludo: the scenario ran to the end', false, e.stack || e.message); } }
    if (want('security')) { try { await security(); } catch (e) { check('security: the probes ran to the end', false, e.stack || e.message); } }
    await sleep(2500); // let the last webhooks be delivered and logged
    try { await database(); } catch (e) { check('the database check ran to the end', false, e.stack || e.message); }
  } finally {
    try { const kAfter = await katikaCounts(); logf('Katika tables after: ', JSON.stringify(kAfter)); const diff = Object.keys(kAfter).filter((t) => kAfter[t] !== kBefore[t]); check('the run left Katika\'s own tables as they were (' + (diff.length ? 'CHANGED: ' + diff.map((t) => t + ' ' + kBefore[t] + '->' + kAfter[t]).join(', ') + ' (the owner\'s own activity can also move these)' : 'no change') + ')', diff.length === 0, diff.join(',')); } catch (e) { logf('katika count failed', e.message); }
    logf('\nwebhook events Katika\'s handler received:', JSON.stringify(hooks.reduce((m, h) => (m[h.event] = (m[h.event] || 0) + 1, m), {})));
    const failed = results.filter((r) => !r.ok);
    logf(`\n=== ${results.length - failed.length} passed, ${failed.length} failed`);
    for (const f of failed) logf('   FAILED: ' + f.name);
    sockets.forEach((s) => { try { s.disconnect(); } catch { /* */ } });
    server.close();
    setTimeout(() => process.exit(failed.length ? 1 : 0), 400);
  }
})();
