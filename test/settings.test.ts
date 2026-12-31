import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { API_SETTINGS } from '../src/lib/settings/registry';
import { SettingsService } from '../src/lib/settings/service';
import { MemoryStore } from '../src/lib/settings/memory-store';
import { SupabaseStore } from '../src/lib/settings/supabase-store';
import { sameValue, validateValue } from '../src/lib/settings/validate';
import type { SettingDef, SettingView } from '../src/lib/settings/types';
import { GAME_MATCH_CONFIGS, resolveMatchConfig } from '../src/lib/games/shared/game-configs';
import { LUDO_AFK_BOUNDS, resolveLudoAfk } from '../src/lib/games/ludo/afk';

const def = (key: string) => API_SETTINGS.find((d) => d.key === key)!;
const clockOf = () => { let n = 0; return () => `2026-12-31T10:00:${String(n++).padStart(2, '0')}.000+00:00`; };
const made = (refreshMs = 10_000) => {
  const store = new MemoryStore(clockOf());
  return { store, svc: new SettingsService(API_SETTINGS, store, refreshMs) };
};
type Body = { settings: SettingView[]; changed?: string[]; fields?: Record<string, string>; conflicts?: string[]; error?: string };
const viewOf = (b: Body, key: string) => b.settings.find((s) => s.key === key)!;
const save = (svc: SettingsService, changes: object, extra: object = {}) => svc.save({ changedBy: 'owner', changes, ...extra });

// ── the registry ─────────────────────────────────────────────────────────────

test('registry: keys are unique, every default passes its own rules, every entry explains itself', () => {
  assert.equal(new Set(API_SETTINGS.map((d) => d.key)).size, API_SETTINGS.length);
  for (const d of API_SETTINGS) {
    const ok = validateValue(d, d.default);
    assert.ok(ok.ok, `${d.key} default: ${ok.ok ? '' : ok.reason}`);
    assert.ok(d.label.length > 0 && d.help.length > 0, d.key);
    if (d.type === 'enum') assert.ok(d.options && d.options.length > 1, d.key);
    if (d.type === 'text') assert.ok(d.maxLength && d.maxLength > 0, d.key);
  }
});

test('defaults that stand for a value the code already has are equal to it', () => {
  const every = Object.keys(GAME_MATCH_CONFIGS);
  const games = every.filter((g) => g !== 'subway-runner'); // its waits are 0 by design: no matchmaking wait to edit
  assert.ok(games.length >= 10 && games.length === every.length - 1);
  assert.equal(GAME_MATCH_CONFIGS['subway-runner' as keyof typeof GAME_MATCH_CONFIGS].groupWaitMs, 0);
  assert.equal(API_SETTINGS.some((d) => d.key.startsWith('matchmaking.subway-runner.')), false);
  for (const g of games) {
    const cfg = GAME_MATCH_CONFIGS[g as keyof typeof GAME_MATCH_CONFIGS];
    assert.equal(def(`matchmaking.${g}.groupWaitMs`).default, cfg.groupWaitMs, g);
    assert.equal(def(`matchmaking.${g}.lobbyWaitMs`).default, cfg.lobbyWaitMs, g);
  }
  assert.equal(API_SETTINGS.filter((d) => d.key.startsWith('matchmaking.')).length, games.length * 2);
  // the allowed range is the one game-configs really enforces, not a number copied from a comment
  const lo = def('matchmaking.chess.groupWaitMs'), hi = def('matchmaking.chess.lobbyWaitMs');
  assert.equal(resolveMatchConfig('chess', { groupWaitMs: 1 }).groupWaitMs, lo.min);
  assert.equal(resolveMatchConfig('chess', { groupWaitMs: 99_999_999 }).groupWaitMs, lo.max);
  assert.equal(resolveMatchConfig('chess', { lobbyWaitMs: 1 }).lobbyWaitMs, hi.min);
  assert.equal(resolveMatchConfig('chess', { lobbyWaitMs: 99_999_999 }).lobbyWaitMs, hi.max);

  const roll = def('ludo.afk.rollTimeoutMs');
  assert.equal(roll.default, resolveLudoAfk(undefined, undefined).rollMs);
  assert.equal(roll.min, LUDO_AFK_BOUNDS.minMs);
  assert.equal(roll.max, LUDO_AFK_BOUNDS.maxMs);
  assert.equal(resolveLudoAfk(undefined, { afk: { rollTimeoutMs: 1 } }).rollMs, roll.min);
  assert.equal(resolveLudoAfk(undefined, { afk: { rollTimeoutMs: 9e9 } }).rollMs, roll.max);
});

test('the luck settings ship off, with the numbers the owner chose, and every one that changes dice needs a note', () => {
  assert.equal(def('ludo.luck.mode').default, 'off');
  assert.deepEqual(def('ludo.luck.mode').options, ['off', 'elo', 'catchup', 'random', 'equal']);
  assert.deepEqual(def('ludo.luck.basePct').default, { min: 3, max: 5 });
  assert.deepEqual(def('ludo.luck.humanMultiplier').default, { min: 1, max: 5 });
  assert.deepEqual(def('ludo.luck.mediumBotMultiplier').default, { min: 1, max: 4 });
  assert.deepEqual(def('ludo.luck.hardBotMultiplier').default, { min: 4, max: 10 });
  assert.equal(def('ludo.luck.equalMultiplier').default, 1);
  assert.equal(def('ludo.luck.capPct').default, 60);
  assert.equal(def('ludo.luck.bannerText').default, '');
  for (const d of API_SETTINGS.filter((x) => x.key.startsWith('ludo.luck.') && x.key !== 'ludo.luck.bannerText')) assert.equal(d.risk, 'fairness', d.key);
});

// ── checking one value ───────────────────────────────────────────────────────

test('validation: every type accepts what it should and refuses the rest', () => {
  const D = (over: Partial<SettingDef>): SettingDef => ({ key: 'a.b', group: 'g', label: 'l', help: 'h', type: 'int', default: 1, appliesTo: 'live', ...over });
  assert.deepEqual(validateValue(D({ type: 'int', min: 5, max: 10 }), 7), { ok: true, value: 7 });
  for (const v of [4, 11, 7.5, '7', NaN, Infinity, null, undefined]) assert.equal(validateValue(D({ type: 'int', min: 5, max: 10 }), v).ok, false, String(v));
  assert.equal(validateValue(D({ type: 'number', min: 0, max: 1 }), 0.5).ok, true);
  for (const v of [-0.1, 1.1, '0.5', NaN]) assert.equal(validateValue(D({ type: 'number', min: 0, max: 1 }), v).ok, false, String(v));
  assert.equal(validateValue(D({ type: 'bool' }), false).ok, true);
  assert.equal(validateValue(D({ type: 'bool' }), 'true').ok, false);
  assert.equal(validateValue(D({ type: 'enum', options: ['a', 'b'] }), 'a').ok, true);
  for (const v of ['c', 1, null]) assert.equal(validateValue(D({ type: 'enum', options: ['a', 'b'] }), v).ok, false);
  assert.equal(validateValue(D({ type: 'text', maxLength: 3 }), 'abc').ok, true);
  for (const v of ['abcd', 3, null]) assert.equal(validateValue(D({ type: 'text', maxLength: 3 }), v).ok, false);
  const R = D({ type: 'range', min: 0, max: 10 });
  assert.deepEqual(validateValue(R, { min: 1, max: 4, extra: 'dropped' }), { ok: true, value: { min: 1, max: 4 } });
  assert.equal(validateValue(R, { min: 3, max: 3 }).ok, true);
  for (const v of [{ min: 5, max: 4 }, { min: -1, max: 4 }, { min: 1, max: 11 }, { min: 1 }, [1, 2], 5, null]) assert.equal(validateValue(R, v).ok, false, JSON.stringify(v));
  assert.ok(sameValue({ min: 1, max: 2 }, { min: 1, max: 2 }) && !sameValue({ min: 1, max: 2 }, { min: 1, max: 3 }) && !sameValue(1, 2));
});

// ── reading ──────────────────────────────────────────────────────────────────

test('a setting that was never saved reads as its default, a key that does not exist is a bug', async () => {
  const { svc } = made();
  assert.equal(svc.get('ludo.luck.mode'), 'off');
  assert.deepEqual(svc.get('ludo.luck.basePct'), { min: 3, max: 5 });
  assert.throws(() => svc.get('ludo.nope'), /unknown setting/);
  const out = await svc.list();
  assert.equal(out.status, 200);
  const b = out.body as Body;
  assert.equal(b.settings.length, API_SETTINGS.length);
  assert.ok(b.settings.every((s) => s.isDefault && s.updatedAt === null && s.updatedBy === null));
});

// ── saving ───────────────────────────────────────────────────────────────────

test('a good save is written, audited with who and why, and read back at once by the same process', async () => {
  const { svc, store } = made();
  const out = await save(svc, { 'ludo.luck.mode': { value: 'catchup', expectedUpdatedAt: null } }, { note: 'Lucky weekend starts' });
  assert.equal(out.status, 200);
  const b = out.body as Body;
  assert.deepEqual(b.changed, ['ludo.luck.mode']);
  assert.equal(viewOf(b, 'ludo.luck.mode').value, 'catchup');
  assert.equal(viewOf(b, 'ludo.luck.mode').isDefault, false);
  assert.equal(viewOf(b, 'ludo.luck.mode').updatedBy, 'owner');
  assert.equal(svc.get('ludo.luck.mode'), 'catchup');
  assert.equal(store.entries.length, 1);
  assert.deepEqual(
    { ...store.entries[0], id: 0, changedAt: '' },
    { id: 0, key: 'ludo.luck.mode', oldValue: 'off', newValue: 'catchup', changedBy: 'owner', changedAt: '', note: 'Lucky weekend starts' },
  );
});

test('saving a value equal to the default removes the saved row, and the audit says it went back', async () => {
  const { svc, store } = made();
  await save(svc, { 'ludo.afk.rollTimeoutMs': { value: 20_000, expectedUpdatedAt: null } });
  const row = store.rows.get('ludo.afk.rollTimeoutMs')!;
  const out = await save(svc, { 'ludo.afk.rollTimeoutMs': { value: 15_000, expectedUpdatedAt: row.updatedAt } });
  assert.equal(out.status, 200);
  assert.equal(store.rows.has('ludo.afk.rollTimeoutMs'), false);
  assert.equal(viewOf(out.body as Body, 'ludo.afk.rollTimeoutMs').isDefault, true);
  assert.deepEqual(store.entries.map((e) => [e.oldValue, e.newValue]), [[15_000, 20_000], [20_000, null]]);
  assert.equal(svc.get('ludo.afk.rollTimeoutMs'), 15_000);
});

test('all or nothing: one bad value and nothing is saved, no row and no audit entry', async () => {
  const { svc, store } = made();
  const out = await save(svc, {
    'ludo.afk.rollTimeoutMs': { value: 20_000, expectedUpdatedAt: null },
    'ludo.luck.capPct': { value: 500, expectedUpdatedAt: null },
    'ludo.not.real': { value: 1, expectedUpdatedAt: null },
  }, { note: 'x' });
  assert.equal(out.status, 422);
  const b = out.body as Body;
  assert.deepEqual(Object.keys(b.fields!).sort(), ['ludo.luck.capPct', 'ludo.not.real']);
  assert.match(b.fields!['ludo.luck.capPct'], /at most 100/);
  assert.equal(store.rows.size, 0);
  assert.equal(store.entries.length, 0);
});

test('a setting with a risk needs a written note; one without does not', async () => {
  const { svc, store } = made();
  const no = await save(svc, { 'ludo.luck.mode': { value: 'elo', expectedUpdatedAt: null } });
  assert.equal(no.status, 422);
  assert.match((no.body as Body).fields!['ludo.luck.mode'], /note is required/);
  const blank = await save(svc, { 'ludo.luck.mode': { value: 'elo', expectedUpdatedAt: null } }, { note: '   ' });
  assert.equal(blank.status, 422);
  assert.equal((await save(svc, { 'ludo.afk.rollTimeoutMs': { value: 20_000, expectedUpdatedAt: null } })).status, 200);
  assert.equal(store.rows.size, 1);
});

test('a key someone else changed since the page loaded is a conflict, and nothing is saved', async () => {
  const { svc, store } = made();
  await save(svc, { 'ludo.afk.rollTimeoutMs': { value: 20_000, expectedUpdatedAt: null } });
  const seen = store.rows.get('ludo.afk.rollTimeoutMs')!.updatedAt;
  await save(svc, { 'ludo.afk.rollTimeoutMs': { value: 30_000, expectedUpdatedAt: seen } }); // the other admin
  const out = await save(svc, {
    'ludo.afk.rollTimeoutMs': { value: 40_000, expectedUpdatedAt: seen },
    'matchmaking.chess.groupWaitMs': { value: 20_000, expectedUpdatedAt: null },
  });
  assert.equal(out.status, 409);
  const b = out.body as Body;
  assert.deepEqual(b.conflicts, ['ludo.afk.rollTimeoutMs']);
  assert.equal(viewOf(b, 'ludo.afk.rollTimeoutMs').value, 30_000); // the page is shown what is really saved
  assert.equal(store.rows.has('matchmaking.chess.groupWaitMs'), false); // the good change was not saved either
  assert.equal(store.entries.length, 2);
  // a key saved by someone else when the page saw none is a conflict too
  const out2 = await save(svc, { 'ludo.afk.rollTimeoutMs': { value: 40_000, expectedUpdatedAt: null } });
  assert.equal(out2.status, 409);
});

test('expectedUpdatedAt must be sent, as the updatedAt seen or null', async () => {
  const { svc, store } = made();
  const missing = await save(svc, { 'ludo.afk.rollTimeoutMs': { value: 20_000 } });
  assert.equal(missing.status, 422);
  const wrong = await save(svc, { 'ludo.afk.rollTimeoutMs': { value: 20_000, expectedUpdatedAt: 5 } });
  assert.equal(wrong.status, 422);
  assert.equal(store.rows.size, 0);
});

test('a value equal to what is already in force changes nothing: no row, no audit entry', async () => {
  const { svc, store } = made();
  const out = await save(svc, { 'ludo.luck.mode': { value: 'off', expectedUpdatedAt: null } });
  assert.equal(out.status, 200);
  assert.deepEqual((out.body as Body).changed, []);
  assert.equal(store.rows.size, 0);
  assert.equal(store.entries.length, 0);
});

test('a malformed request is refused before anything is read', async () => {
  const { svc } = made();
  for (const body of [null, 'x', {}, { changedBy: 'o' }, { changedBy: 'o', changes: {} }, { changedBy: 'o', changes: [] }, { changedBy: '', changes: { a: 1 } }, { changedBy: 'o'.repeat(81), changes: { a: 1 } }, { changedBy: 'o', changes: { a: 1 }, note: 5 }, { changedBy: 'o', changes: { a: 1 }, note: 'n'.repeat(201) }]) {
    assert.equal((await svc.save(body)).status, 400, JSON.stringify(body));
  }
});

// ── the store goes away ──────────────────────────────────────────────────────

test('a store that cannot be reached: the last values stay, saves and the page answer 503, nothing changes', async () => {
  const { svc, store } = made();
  await save(svc, { 'ludo.afk.rollTimeoutMs': { value: 20_000, expectedUpdatedAt: null } });
  store.failNext = true;
  assert.equal(await svc.refresh(), false);
  assert.equal(svc.get('ludo.afk.rollTimeoutMs'), 20_000); // kept
  store.failNext = true;
  const down = await svc.list();
  assert.equal(down.status, 200); // the page still opens, on the defaults, and says why
  assert.match((down.body as { storeError: string }).storeError, /cannot be read/);
  assert.ok((down.body as Body).settings.every((s) => s.isDefault));
  store.failNext = true;
  assert.equal((await save(svc, { 'ludo.afk.rollTimeoutMs': { value: 25_000, expectedUpdatedAt: null } })).status, 503);
  assert.equal(store.rows.get('ludo.afk.rollTimeoutMs')!.value, 20_000);
  const never = new SettingsService(API_SETTINGS, store);
  store.failNext = true;
  await never.refresh();
  assert.equal(never.get('ludo.luck.mode'), 'off'); // never loaded: the default, not an error
});

test('a saved row that breaks its own rules (edited by hand in the database) is ignored, not trusted', async () => {
  const { svc, store } = made();
  store.rows.set('ludo.luck.capPct', { key: 'ludo.luck.capPct', value: 9999, updatedBy: 'hand', updatedAt: 't1' });
  store.rows.set('ludo.luck.mode', { key: 'ludo.luck.mode', value: 'wild', updatedBy: 'hand', updatedAt: 't2' });
  store.rows.set('not.in.registry', { key: 'not.in.registry', value: 1, updatedBy: 'hand', updatedAt: 't3' });
  await svc.refresh();
  assert.equal(svc.get('ludo.luck.capPct'), 60);
  assert.equal(svc.get('ludo.luck.mode'), 'off');
  const b = (await svc.list()).body as Body;
  assert.ok(b.settings.every((s) => s.isDefault));
});

test('another process sees a save after its next refresh, not before', async () => {
  const store = new MemoryStore(clockOf());
  const a = new SettingsService(API_SETTINGS, store);
  const b = new SettingsService(API_SETTINGS, store, 15);
  await a.save({ changedBy: 'owner', changes: { 'ludo.afk.rollTimeoutMs': { value: 20_000, expectedUpdatedAt: null } } });
  assert.equal(b.get('ludo.afk.rollTimeoutMs'), 15_000);
  b.start();
  try {
    for (let i = 0; i < 40 && b.get('ludo.afk.rollTimeoutMs') !== 20_000; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(b.get('ludo.afk.rollTimeoutMs'), 20_000);
  } finally {
    b.stop();
  }
});

// ── the audit ────────────────────────────────────────────────────────────────

test('the audit lists newest first, pages by id, and refuses a bad limit', async () => {
  const { svc } = made();
  let seen: string | null = null;
  for (const v of [20_000, 25_000, 30_000]) {
    const out = await save(svc, { 'ludo.afk.rollTimeoutMs': { value: v, expectedUpdatedAt: seen } });
    seen = viewOf(out.body as Body, 'ludo.afk.rollTimeoutMs').updatedAt;
  }
  const all = (await svc.audit({})).body as { entries: { id: number; newValue: number }[] };
  assert.deepEqual(all.entries.map((e) => e.newValue), [30_000, 25_000, 20_000]);
  const page = (await svc.audit({ limit: '1', before: String(all.entries[0].id) })).body as { entries: { newValue: number }[] };
  assert.deepEqual(page.entries.map((e) => e.newValue), [25_000]);
  for (const q of [{ limit: '0' }, { limit: '201' }, { limit: 'x' }, { limit: '1.5' }, { before: 'x' }, { before: '0' }]) assert.equal((await svc.audit(q)).status, 400, JSON.stringify(q));
});

// ── the database store, against a fake client ────────────────────────────────

test('the Supabase store sends the save as one database call and understands both answers', async () => {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  let answer: { data: unknown; error: { message: string } | null } = { data: { ok: true }, error: null };
  const db = { rpc: async (name: string, args: Record<string, unknown>) => { calls.push({ name, args }); return answer; } };
  const store = new SupabaseStore(db as never);
  const change = { key: 'ludo.luck.mode', delete: false, value: 'elo', oldValue: 'off', expectedUpdatedAt: null };
  assert.deepEqual(await store.apply({ changes: [change], changedBy: 'owner', note: 'n' }), { ok: true });
  assert.equal(calls[0].name, 'save_runtime_settings');
  assert.deepEqual(calls[0].args, { p_changes: [change], p_changed_by: 'owner', p_note: 'n' });
  answer = { data: { ok: false, conflicts: ['ludo.luck.mode'] }, error: null };
  assert.deepEqual(await store.apply({ changes: [change], changedBy: 'owner', note: null }), { ok: false, conflicts: ['ludo.luck.mode'] });
  answer = { data: null, error: { message: 'boom' } };
  await assert.rejects(store.apply({ changes: [change], changedBy: 'owner', note: null }), /boom/);
  answer = { data: { weird: true }, error: null };
  await assert.rejects(store.apply({ changes: [change], changedBy: 'owner', note: null }), /unexpected answer/);
});

test('the Supabase store reads rows and the audit into the shapes the service uses', async () => {
  const rows = [{ key: 'ludo.luck.mode', value: 'elo', updated_by: 'owner', updated_at: '2026-12-31T10:00:00.123456+00:00' }];
  const log = [{ id: 7, key: 'ludo.luck.mode', old_value: 'off', new_value: 'elo', changed_by: 'owner', changed_at: 't', note: null }];
  const seen: string[] = [];
  const builder = (data: unknown[]) => {
    const b: Record<string, unknown> = {
      select: () => b, order: () => b, limit: (n: number) => { seen.push(`limit ${n}`); return b; }, lt: (c: string, v: number) => { seen.push(`${c}<${v}`); return b; },
      then: (ok: (v: unknown) => unknown) => ok({ data, error: null }),
    };
    return b;
  };
  const db = { from: (t: string) => builder(t === 'runtime_settings' ? rows : log) };
  const store = new SupabaseStore(db as never);
  assert.deepEqual(await store.loadAll(), [{ key: 'ludo.luck.mode', value: 'elo', updatedBy: 'owner', updatedAt: '2026-12-31T10:00:00.123456+00:00' }]);
  assert.deepEqual(await store.audit({ limit: 5, before: 9 }), [{ id: 7, key: 'ludo.luck.mode', oldValue: 'off', newValue: 'elo', changedBy: 'owner', changedAt: 't', note: null }]);
  assert.deepEqual(seen, ['limit 5', 'id<9']);
});

// ── the routes ───────────────────────────────────────────────────────────────

test('every settings route goes through the owner-only wrapper, which wants the live key', () => {
  for (const f of ['src/app/v1/settings/route.ts', 'src/app/v1/settings/audit/route.ts']) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    assert.match(src, /ownerOnly\(req,/, f);
    assert.doesNotMatch(src, /getSettings|supabase/i, `${f} must not reach the store itself`);
  }
  const http = readFileSync(new URL('../src/lib/settings/http.ts', import.meta.url), 'utf8');
  assert.match(http, /withApiKey\(withoutOwnOrigin\(req\)/);
  assert.match(http, /ctx\.keyType !== 'live'[\s\S]*status: 403/);
});

test('the database script saves in one transaction, takes saves one at a time and is open only to the service role', () => {
  const sql = readFileSync(new URL('../script/runtime-settings-schema.sql', import.meta.url), 'utf8');
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /enable row level security/g);
  assert.match(sql, /revoke all on function save_runtime_settings[\s\S]*from public/);
  assert.match(sql, /grant execute on function save_runtime_settings[\s\S]*to service_role/);
  assert.doesNotMatch(sql, /grant [^;]*\b(anon|authenticated)\b/);
});
