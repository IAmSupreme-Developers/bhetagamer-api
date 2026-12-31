import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import { API_SETTINGS } from '../src/lib/settings/registry';
import { SettingsService } from '../src/lib/settings/service';
import { MemoryStore } from '../src/lib/settings/memory-store';
import { isSameOrigin, withoutOwnOrigin } from '../src/lib/settings/origin';
import {
  blocksOf, buildChanges, changedKeys, describeError, draftOf, formatValue, gameName, isChanged, makeDrafts, noteNeeded, parseDraft, shownDraft, tableSummary,
} from '../src/app/admin/settings/_lib/draft';
import type { SettingView } from '../src/lib/settings/types';

const fresh = async (): Promise<{ list: SettingView[]; svc: SettingsService }> => {
  const svc = new SettingsService(API_SETTINGS, new MemoryStore());
  return { svc, list: ((await svc.list()).body as { settings: SettingView[] }).settings };
};
const by = (list: SettingView[], key: string) => list.find((s) => s.key === key)!;

test('a setting becomes a draft an input can hold (times in seconds), and an untouched draft is not a change', async () => {
  const { list } = await fresh();
  assert.deepEqual(draftOf(by(list, 'ludo.luck.basePct')), { min: '3', max: '5' });
  assert.equal(draftOf(by(list, 'ludo.luck.mode')), 'off');
  assert.equal(draftOf(by(list, 'ludo.afk.rollTimeoutMs')), '15'); // saved as 15000 ms, shown as 15 s
  assert.equal(draftOf(by(list, 'ludo.luck.bannerText')), '');
  const drafts = makeDrafts(list);
  assert.deepEqual(changedKeys(list, drafts), []);
  assert.deepEqual(buildChanges(list, drafts), { changes: {}, errors: {} });
});

test('drafts are read back as typed values in the saved unit; empty or non-numeric boxes are not values', async () => {
  const { list } = await fresh();
  const roll = by(list, 'ludo.afk.rollTimeoutMs'), range = by(list, 'ludo.luck.basePct');
  assert.deepEqual(parseDraft(roll, '20'), { ok: true, value: 20000 });   // 20 s is saved as 20000 ms
  assert.deepEqual(parseDraft(roll, '0.5'), { ok: true, value: 500 });
  assert.deepEqual(parseDraft(range, { min: '2.5', max: '6' }), { ok: true, value: { min: 2.5, max: 6 } }); // percentages are not scaled
  for (const bad of ['', '  ', 'abc', 'NaN', 'Infinity']) assert.equal(parseDraft(roll, bad).ok, false, bad);
  assert.equal(parseDraft(range, { min: '1', max: '' }).ok, false);
  assert.equal(parseDraft(range, '3').ok, false);
  assert.equal(parseDraft(roll, undefined).ok, false);
  assert.equal(isChanged(roll, ''), true);        // a box typed into but not readable counts as changed, so the page points at it
  assert.equal(isChanged(roll, '15'), false);
  assert.equal(isChanged(roll, '15.0'), false);
});

test('only changed settings are sent, in the saved unit, each with the updatedAt the page saw; unreadable drafts block the send', async () => {
  const { list, svc } = await fresh();
  const drafts = makeDrafts(list);
  drafts['ludo.afk.rollTimeoutMs'] = '20';
  drafts['ludo.luck.mode'] = 'catchup';
  assert.deepEqual(buildChanges(list, drafts), {
    changes: {
      'ludo.afk.rollTimeoutMs': { value: 20000, expectedUpdatedAt: null },
      'ludo.luck.mode': { value: 'catchup', expectedUpdatedAt: null },
    },
    errors: {},
  });
  drafts['ludo.luck.capPct'] = '';
  assert.deepEqual(Object.keys(buildChanges(list, drafts).errors), ['ludo.luck.capPct']);

  drafts['ludo.luck.capPct'] = '60';
  const out = await svc.save({ changedBy: 'owner', note: 'n', changes: buildChanges(list, drafts).changes });
  assert.equal(out.status, 200);
  const after = (out.body as { settings: SettingView[] }).settings;
  assert.equal(by(after, 'ludo.afk.rollTimeoutMs').value, 20000);
  const next = makeDrafts(after);
  assert.equal(next['ludo.afk.rollTimeoutMs'], '20');
  next['ludo.afk.rollTimeoutMs'] = '25';
  const stamp = by(after, 'ludo.afk.rollTimeoutMs').updatedAt;
  assert.ok(stamp);
  assert.equal(buildChanges(after, next).changes['ludo.afk.rollTimeoutMs'].expectedUpdatedAt, stamp);
});

test('the note is asked for exactly when a changed setting carries a risk', async () => {
  const { list } = await fresh();
  assert.equal(noteNeeded(list, ['ludo.afk.rollTimeoutMs']), false);
  assert.equal(noteNeeded(list, ['ludo.afk.rollTimeoutMs', 'ludo.luck.mode']), true);
  assert.equal(noteNeeded(list, []), false);
  assert.equal(noteNeeded(list, ['ludo.luck.bannerText']), false); // announcing text is not a fairness setting
});

test('the page is laid out as rows, a closed fine-tuning part and one table per many-games block, in the order the server lists them', async () => {
  const { list } = await fresh();
  const blocks = blocksOf(list);
  assert.deepEqual(blocks.map((g) => g.name), ['Ludo luck', 'Ludo clocks', 'Matchmaking']);
  const luck = blocks[0];
  assert.deepEqual(luck.rows.map((r) => r.key), ['ludo.luck.mode', 'ludo.luck.bannerText']);
  assert.equal(luck.fine.length, 6);
  assert.ok(luck.fine.every((s) => s.advanced));
  const mm = blocks[2].tables[0];
  assert.equal(mm.name, 'Matchmaking waits');
  assert.deepEqual(mm.cols, ['Wait before checking groups', 'Wait for the lobby to fill']);
  assert.ok(mm.games.length >= 9 && mm.games.every((g) => Object.keys(g.cells).length === 2));
  assert.equal(blocks[2].rows.length, 0);
  // every setting appears exactly once
  const seen = [...blocks.flatMap((g) => [...g.rows, ...g.fine, ...g.tables.flatMap((t) => t.games.flatMap((r) => Object.values(r.cells)))])].map((s) => s.key);
  assert.equal(new Set(seen).size, list.length);
  assert.equal(seen.length, list.length);
  const sum = tableSummary(mm);
  assert.equal(sum.away, 0);
  assert.equal(sum.allSame, true);
  assert.equal(sum.line, 'Wait before checking groups: 15 s · Wait for the lobby to fill: 10 s');
});

test('values read in plain words, with their units (seconds for times)', async () => {
  const { list } = await fresh();
  assert.equal(formatValue({ min: 3, max: 5 }, by(list, 'ludo.luck.basePct')), '3 to 5%');
  assert.equal(formatValue({ min: 1, max: 5 }, by(list, 'ludo.luck.humanMultiplier')), '1 to 5×');
  assert.equal(formatValue(15000, by(list, 'ludo.afk.rollTimeoutMs')), '15 s');
  assert.equal(formatValue(2500, by(list, 'ludo.afk.rollTimeoutMs')), '2.5 s');
  assert.equal(formatValue('catchup'), 'catchup');
  assert.equal(formatValue(''), '(empty)');
  assert.equal(formatValue(null), 'default');
  assert.equal(formatValue(true), 'on');
  assert.equal(shownDraft(by(list, 'ludo.afk.rollTimeoutMs'), '20'), '20 s');
  assert.equal(shownDraft(by(list, 'ludo.afk.rollTimeoutMs'), ''), '… s');
  assert.equal(gameName('tictactoe'), 'Tic-tac-toe');
  assert.equal(gameName('ludo'), 'Ludo');
});

test('failures are explained in a sentence the owner can act on', () => {
  assert.match(describeError(0, null), /Cannot reach/);
  assert.match(describeError(401, { error: 'Invalid API key' }), /not accepted/);
  assert.match(describeError(403, { error: 'Origin not allowed for this API key' }), /ALLOWED_ORIGINS/);
  assert.match(describeError(403, { error: 'Settings need the live API key' }), /live API key/);
  assert.match(describeError(503, { error: 'x' }), /nothing was changed/);
  assert.equal(describeError(500, { error: 'boom' }), 'boom');
  assert.match(describeError(500, null), /failed \(500\)/);
});

// ── the owner-origin shortcut on the server ──────────────────────────────────

test('only a request from this server\'s own page loses its Origin; any other origin is left alone', () => {
  assert.equal(isSameOrigin('http://localhost:3000', 'localhost:3000'), true);
  assert.equal(isSameOrigin('https://api.example.com', 'api.example.com'), true);
  for (const [o, h] of [['https://evil.example', 'api.example.com'], ['http://localhost:3001', 'localhost:3000'], ['https://api.example.com.evil.io', 'api.example.com'], [null, 'a'], ['http://a', null], ['not a url', 'a']] as const) {
    assert.equal(isSameOrigin(o, h), false, `${o} vs ${h}`);
  }
  const mk = (origin: string | null, host: string) => new NextRequest('http://localhost:3000/v1/settings', {
    method: 'PATCH', headers: { ...(origin ? { origin } : {}), host, authorization: 'Bearer k', 'content-type': 'application/json' }, body: '{"a":1}',
  });
  const own = withoutOwnOrigin(mk('http://localhost:3000', 'localhost:3000'));
  assert.equal(own.headers.get('origin'), null);
  assert.equal(own.headers.get('authorization'), 'Bearer k'); // the key is still required and still sent
  assert.equal(own.method, 'PATCH');
  const other = mk('https://evil.example', 'localhost:3000');
  assert.equal(withoutOwnOrigin(other), other);
  assert.equal(withoutOwnOrigin(other).headers.get('origin'), 'https://evil.example');
});

// ── the page itself ──────────────────────────────────────────────────────────

test('the page keeps the key in this tab only, sends it as a Bearer header, and never in a URL or the disk', () => {
  const base = '../src/app/admin/settings/';
  const page = readFileSync(new URL(`${base}_components/SettingsPage.tsx`, import.meta.url), 'utf8');
  const client = readFileSync(new URL(`${base}_lib/client.ts`, import.meta.url), 'utf8');
  assert.match(page, /sessionStorage\.setItem\(KEY_STORE/);
  assert.doesNotMatch(page + client, /localStorage|document\.cookie/);
  assert.match(client, /Authorization: `Bearer \$\{key\}`/);
  assert.doesNotMatch(client, /\?[^`'"]*key=|\$\{key\}\/|[?&]token=/);
  assert.match(page, /type="password"/);
  assert.match(page, /autoComplete="off"/);
  const route = readFileSync(new URL(`${base}page.tsx`, import.meta.url), 'utf8');
  assert.match(route, /robots: \{ index: false, follow: false \}/);
});

test('the page uses the real route paths', () => {
  const client = readFileSync(new URL('../src/app/admin/settings/_lib/client.ts', import.meta.url), 'utf8');
  for (const p of ["'/v1/settings'", '`/v1/settings/audit?limit=${limit}`']) assert.ok(client.includes(p), p);
  for (const f of ['src/app/v1/settings/route.ts', 'src/app/v1/settings/audit/route.ts']) assert.ok(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').length > 0);
});
