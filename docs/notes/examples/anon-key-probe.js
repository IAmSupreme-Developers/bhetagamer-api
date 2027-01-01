/**
 * What can a stranger with the PUBLIC anon key (it ships inside the apps) see? For each table of both databases: how many rows the database would show them.
 * A count only: no row is read and nothing is written. Run on 1 Jan 2027: Katika answered 'permission denied' everywhere (its 12 tables without row security
 * were still closed, because the anon role has no grants on them), the game server's tables showed 0 rows. Run it again after any schema change.
 * node docs/notes/examples/anon-key-probe.js
 */
const fs = require('fs');
const dotenv = require('C:/Users/Ado Daniel NJ/Documents/GitHub/katika-server/node_modules/dotenv');
const load = (p) => dotenv.parse(fs.readFileSync(p));
const targets = [
  { name: 'Katika (skibag)', env: load('C:/Users/Ado Daniel NJ/Documents/GitHub/katika-server/.env'), urlKey: 'SUPABASE_URL', anonKey: 'SUPABASE_ANON_KEY',
    tables: ['user','player_profile','wallet','transactions','sessions','login_attempts','email_verification_token','password_reset_token','referral_programs','referral_invites','referral_rewards','wallet_ledger_entries','bets','bet_settlements','notifications','bet_flags','match_reports','referral_events','referral_event_rules','referral_accruals','account_deletion_requests','bots','player_ratings','rating_changes','runtime_settings','runtime_settings_audit'] },
  { name: 'Beta Gamer game server', env: load('C:/Users/Ado Daniel NJ/Documents/GitHub/bhetagamer-api/.env'), urlKey: 'NEXT_PUBLIC_SUPABASE_URL', anonKey: 'NEXT_PUBLIC_SUPABASE_ANON_KEY',
    tables: ['tenants','sessions_chess','sessions_checkers','sessions_connect4','sessions_tictactoe','sessions_subway_runner','sessions_pool','sessions_chkobe','sessions_archery','sessions_ludo','sessions_fight_arena','sessions_football','webhook_deliveries','usage_events','tenant_bots','game_records','bot_training_jobs','bot_matchmaking_config','tenant_integrity'] },
];
(async () => {
  for (const t of targets) {
    const url = t.env[t.urlKey], key = t.env[t.anonKey];
    if (!url || !key) { console.log(`${t.name}: no anon key in .env, skipped`); continue; }
    console.log(`\n${t.name}: what the anonymous (public) key can see`);
    let exposed = 0, denied = 0, other = 0;
    for (const table of t.tables) {
      let line;
      try {
        const r = await fetch(`${url}/rest/v1/${table}?select=*&limit=0`, { headers: { apikey: key, authorization: `Bearer ${key}`, prefer: 'count=exact' } });
        const range = r.headers.get('content-range') || '';
        const total = Number((range.split('/')[1] || '').replace('*', '')) ;
        if (r.status >= 200 && r.status < 300) {
          if (Number.isFinite(total) && total > 0) { line = `EXPOSED  ${String(total).padStart(5)} row(s) readable by anyone`; exposed++; }
          else { line = `closed   (answers, but shows 0 rows: row security is filtering, or the table is empty)`; denied++; }
        } else { const b = await r.json().catch(() => ({})); line = `denied   ${r.status} ${b.code || ''} ${String(b.message || '').slice(0, 60)}`; denied++; }
      } catch (e) { line = `error    ${e.message}`; other++; }
      console.log(`  ${table.padEnd(28)} ${line}`);
    }
    console.log(`  => ${exposed} table(s) readable by a stranger, ${denied} closed, ${other} errors`);
  }
})();
