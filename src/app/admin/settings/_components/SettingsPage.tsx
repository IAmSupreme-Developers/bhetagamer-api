'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AuditEntry, SettingView } from '@/lib/settings/types';
import { ApiFail, loadAudit, loadSettings, saveSettings } from '../_lib/client';
import {
  blocksOf, buildChanges, changedKeys, describeError, draftOf, formatValue, gameName, makeDrafts, noteNeeded, scaleOf, shownDraft, tableSummary, unitLabel,
  type Draft, type Drafts, type TableBlock,
} from '../_lib/draft';
import { s } from './styles';

const KEY_STORE = 'beta_gamer_owner_key';   // sessionStorage: gone when the tab closes, never saved to disk
const NAME_STORE = 'beta_gamer_owner_name';

type Notice = { kind: 'ok' | 'error' | 'warn'; text: string } | null;

const ago = (iso: string): string => {
  const sec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (sec < 60) return 'just now';
  if (sec < 3600) return `${Math.round(sec / 60)} min ago`;
  if (sec < 86400) return `${Math.round(sec / 3600)} h ago`;
  return `${Math.round(sec / 86400)} d ago`;
};

export function SettingsPage() {
  const [key, setKey] = useState<string | null>(null);
  const [keyText, setKeyText] = useState('');
  const [signInError, setSignInError] = useState('');
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);

  const [list, setList] = useState<SettingView[]>([]);
  const [storeError, setStoreError] = useState('');
  const [drafts, setDrafts] = useState<Drafts>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [conflicted, setConflicted] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [noteOpen, setNoteOpen] = useState(false);
  const [name, setName] = useState('owner');
  const [notice, setNotice] = useState<Notice>(null);
  const [audit, setAudit] = useState<AuditEntry[] | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [openBlocks, setOpenBlocks] = useState<Record<string, boolean>>({});

  const signOut = useCallback((why = '') => {
    try { sessionStorage.removeItem(KEY_STORE); } catch { /* storage unavailable: nothing to clear */ }
    setKey(null); setList([]); setDrafts({}); setAudit(null); setNotice(null); setSignInError(why);
  }, []);

  const load = useCallback(async (k: string) => {
    const [cfg, log] = await Promise.all([loadSettings(k), loadAudit(k).catch(() => null)]);
    setList(cfg.settings);
    setStoreError(cfg.storeError ?? '');
    setDrafts(makeDrafts(cfg.settings));
    setAudit(log ? log.entries : null);
  }, []);

  // Pick the key back up when the page is reloaded in the same tab.
  useEffect(() => {
    let stored: string | null = null;
    try {
      stored = sessionStorage.getItem(KEY_STORE);
      const n = sessionStorage.getItem(NAME_STORE);
      if (n) setName(n);
    } catch { /* storage unavailable: sign in each time */ }
    if (!stored) { setReady(true); return; }
    load(stored)
      .then(() => setKey(stored))
      .catch((e) => { if (e instanceof ApiFail && e.status === 401) signOut('The saved key was not accepted. Enter it again.'); else setSignInError(describeError(e instanceof ApiFail ? e.status : 0, e instanceof ApiFail ? e.body : null)); })
      .finally(() => setReady(true));
  }, [load, signOut]);

  async function signIn(e: React.FormEvent) {
    e.preventDefault();
    const k = keyText.trim();
    if (!k) { setSignInError('Enter the owner key.'); return; }
    setBusy(true); setSignInError('');
    try {
      await load(k);
      try { sessionStorage.setItem(KEY_STORE, k); } catch { /* the page still works until it is closed */ }
      setKey(k); setKeyText('');
    } catch (err) {
      const f = err instanceof ApiFail ? err : new ApiFail(0, null);
      setSignInError(describeError(f.status, f.body));
    } finally {
      setBusy(false);
    }
  }

  const changed = useMemo(() => changedKeys(list, drafts), [list, drafts]);
  const needsNote = useMemo(() => noteNeeded(list, changed), [list, changed]);
  const blocks = useMemo(() => blocksOf(list), [list]);
  const storeDown = !!storeError;

  const setDraft = (k: string, d: Draft) => { setDrafts((cur) => ({ ...cur, [k]: d })); setFieldErrors((cur) => { const { [k]: _gone, ...rest } = cur; return rest; }); };
  const setMany = (keys: string[], d: Draft) => setDrafts((cur) => ({ ...cur, ...Object.fromEntries(keys.map((k) => [k, d])) }));

  function discard() {
    setDrafts(makeDrafts(list)); setFieldErrors({}); setConflicted({}); setNote(''); setNoteOpen(false); setNotice(null);
  }

  async function save() {
    if (!key) return;
    const who = name.trim();
    if (!who) { setNotice({ kind: 'error', text: 'Say who is making the change (the name box at the top).' }); return; }
    const built = buildChanges(list, drafts);
    if (Object.keys(built.errors).length) { setFieldErrors(built.errors); setNotice({ kind: 'error', text: 'Some boxes are empty or not numbers. Nothing was saved.' }); return; }
    if (needsNote && !note.trim()) { setNoteOpen(true); setNotice({ kind: 'error', text: 'Write a short reason first: one of these changes how fair a game is.' }); return; }
    setBusy(true); setNotice(null); setFieldErrors({}); setConflicted({});
    try { sessionStorage.setItem(NAME_STORE, who); } catch { /* not remembered: fine */ }
    try {
      const out = await saveSettings(key, { changes: built.changes, changedBy: who, ...(note.trim() ? { note: note.trim() } : {}) });
      setList(out.settings); setDrafts(makeDrafts(out.settings)); setNote(''); setNoteOpen(false);
      setNotice({ kind: 'ok', text: out.changed.length ? `Saved ${out.changed.length} change${out.changed.length === 1 ? '' : 's'}. Matches that start from now use them.` : 'Nothing was different, so nothing was saved.' });
      loadAudit(key).then((r) => setAudit(r.entries)).catch(() => {});
    } catch (err) {
      const f = err instanceof ApiFail ? err : new ApiFail(0, null);
      const body = f.body as { fields?: Record<string, string>; conflicts?: string[]; settings?: SettingView[] } | null;
      if (f.status === 401) { signOut('The key was not accepted any more. Enter it again.'); return; }
      if (f.status === 422 && body?.fields) {
        setFieldErrors(body.fields);
        setNotice({ kind: 'error', text: 'Some values are not valid. Nothing was saved.' });
      } else if (f.status === 409 && body?.conflicts && body.settings) {
        // Someone else saved these since this page loaded: show what is really saved, keep the other edits.
        const fresh = body.settings;
        const says: Record<string, string> = {};
        for (const k of body.conflicts) {
          const row = fresh.find((x) => x.key === k);
          says[k] = row?.updatedBy ? `Changed by ${row.updatedBy} since you opened this page; it shows what they saved.` : 'Changed since you opened this page; it shows what is saved.';
        }
        setList(fresh);
        setDrafts((cur) => {
          const next: Drafts = { ...makeDrafts(fresh) };
          for (const k of Object.keys(cur)) if (!body.conflicts!.includes(k) && fresh.some((x) => x.key === k)) next[k] = cur[k];
          return next;
        });
        setConflicted(says);
        setNotice({ kind: 'warn', text: 'Nothing was saved: someone else changed one of these first. Look at the marked fields, then save again.' });
      } else {
        setNotice({ kind: 'error', text: describeError(f.status, f.body) });
      }
    } finally {
      setBusy(false);
    }
  }

  // ── signed out ───────────────────────────────────────────────────────────────
  if (!key) {
    return (
      <main style={s.page}>
        <form onSubmit={signIn} style={s.login}>
          <h1 style={s.h1}>Runtime settings</h1>
          <p style={s.sub}>Enter the owner (live) API key. It stays in this tab only and is sent to this server.</p>
          <label htmlFor="owner-key" style={{ ...s.muted, display: 'block', margin: '18px 0 6px' }}>Owner key</label>
          <input id="owner-key" type="password" autoComplete="off" value={keyText} onChange={(e) => setKeyText(e.target.value)} style={{ ...s.field, textAlign: 'left', width: '100%' }} disabled={!ready || busy} />
          <p role="alert" style={{ color: 'var(--bad)', fontSize: 14, margin: '8px 0', minHeight: 20 }}>{signInError}</p>
          <button type="submit" style={{ ...s.primary, ...(!ready || busy ? s.off : {}) }} disabled={!ready || busy}>{busy ? 'Checking…' : 'Continue'}</button>
        </form>
      </main>
    );
  }

  // ── signed in ────────────────────────────────────────────────────────────────
  const last = audit?.[0];
  return (
    <main style={s.page}>
      <div style={s.wrap}>
        <header style={s.header}>
          <div style={s.headTitle}>
            <h1 style={s.h1}>Runtime settings</h1>
            <p style={s.sub}>Values the game server uses. A saved change is used within about 10 seconds, no restart. Matches already running keep theirs.</p>
          </div>
          <div style={s.headTools}>
            <p style={s.last}>
              {last ? (
                <>Last change: <strong style={s.strong}>{list.find((x) => x.key === last.key)?.label ?? last.key}</strong><br />{last.changedBy} · {ago(last.changedAt)} ·{' '}
                  <button type="button" style={s.link} onClick={() => setHistoryOpen((v) => !v)}>{historyOpen ? 'Hide changes' : 'See all changes'}</button></>
              ) : 'No change has been saved yet.'}
            </p>
            <div title="Who is recorded as making a change">
              <label htmlFor="who" style={{ ...s.muted, display: 'block', fontSize: 11 }}>Changing as</label>
              <input id="who" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} style={{ ...s.field, textAlign: 'left', width: 120, padding: '5px 8px', fontSize: 13 }} />
            </div>
            <button type="button" style={{ ...s.button, padding: '5px 10px', fontSize: 13 }} onClick={() => signOut()}>Sign out</button>
          </div>
        </header>

        {storeDown && <p role="status" style={{ ...s.notice, ...s.warn }}>{storeError}</p>}

        {historyOpen && (
          <section style={s.card} aria-label="Recent changes">
            <h2 style={s.h2}>Recent changes</h2>
            {audit === null && <p style={s.muted}>The history could not be loaded.</p>}
            {audit && audit.length === 0 && <p style={s.muted}>Nothing has been changed yet.</p>}
            {audit && audit.map((e) => {
              const def = list.find((x) => x.key === e.key);
              return (
                <p key={e.id} style={s.logRow}>
                  <strong style={s.strong}>{def?.label ?? e.key}</strong>{' '}
                  <span style={{ color: 'var(--muted)' }}>{formatValue(e.oldValue, def)} → {e.newValue === null ? 'back to default' : formatValue(e.newValue, def)}</span><br />
                  <span style={{ ...s.muted, fontSize: 12 }}>{e.changedBy} · {new Date(e.changedAt).toLocaleString()}{e.note ? ` · ${e.note}` : ''}</span>
                </p>
              );
            })}
          </section>
        )}

        {blocks.map((g) => (
          <div key={g.name} style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            {(g.rows.length > 0 || g.fine.length > 0) && (
              <section style={s.card} aria-label={g.name}>
                <h2 style={s.h2}>{g.name}</h2>
                {g.rows.map((it) => (
                  <Row key={it.key} it={it} d={drafts[it.key]} dirty={changed.includes(it.key)} error={fieldErrors[it.key]} conflict={conflicted[it.key]} onChange={(d) => setDraft(it.key, d)} />
                ))}
                {g.fine.length > 0 && (
                  <Fine items={g.fine} open={!!openBlocks[g.name] || g.fine.some((i) => changed.includes(i.key))} onToggle={() => setOpenBlocks((o) => ({ ...o, [g.name]: !o[g.name] }))}>
                    {g.fine.map((it) => (
                      <Row key={it.key} quiet it={it} d={drafts[it.key]} dirty={changed.includes(it.key)} error={fieldErrors[it.key]} conflict={conflicted[it.key]} onChange={(d) => setDraft(it.key, d)} />
                    ))}
                  </Fine>
                )}
              </section>
            )}
            {g.tables.map((t) => (
              <GameTable key={t.name} t={t} drafts={drafts} changed={changed} errors={fieldErrors}
                open={!!openBlocks[t.name] || t.games.some((r) => Object.values(r.cells).some((c) => changed.includes(c.key)))}
                onToggle={() => setOpenBlocks((o) => ({ ...o, [t.name]: !o[t.name] }))} onChange={setDraft} onAll={setMany} />
            ))}
          </div>
        ))}
      </div>

      {(changed.length > 0 || notice) && (
        <div style={s.bar}>
          <div style={s.barIn}>
            {notice && <p role="status" style={{ ...s.notice, ...(notice.kind === 'ok' ? s.ok : notice.kind === 'warn' ? s.warn : s.bad), flexBasis: '100%' }}>{notice.text}</p>}
            {changed.length > 0 && (
              <>
                <span style={{ fontSize: 14 }} aria-live="polite"><strong>{changed.length} change{changed.length === 1 ? '' : 's'}</strong> <span style={{ color: 'var(--muted)' }}>not saved</span></span>
                <div style={{ flex: 1, minWidth: 160 }}>
                  {noteOpen || needsNote ? (
                    <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} aria-label={needsNote ? 'Note (required)' : 'Note'} autoFocus={needsNote}
                      placeholder={needsNote ? 'Why? (required for these changes)' : 'Why? (optional)'} style={{ ...s.field, textAlign: 'left', width: '100%', ...(needsNote && !note.trim() ? { borderColor: 'var(--warn-fg)' } : {}) }} />
                  ) : (
                    <button type="button" style={s.link} onClick={() => setNoteOpen(true)}>Add a note</button>
                  )}
                </div>
                <button type="button" style={{ ...s.button, ...(busy ? s.off : {}) }} onClick={discard} disabled={busy}>Discard</button>
                <button type="button" style={{ ...s.primary, ...(busy || storeDown ? s.off : {}) }} onClick={save} disabled={busy || storeDown} title={storeDown ? 'The saved settings cannot be read yet' : undefined}>{busy ? 'Saving…' : 'Save changes'}</button>
              </>
            )}
          </div>
        </div>
      )}
    </main>
  );
}

/** The one sentence under a setting, with the number being typed standing out. */
function Effect({ text, value }: { text: string; value: string }) {
  const [before, after] = text.split('{value}');
  return <>{before}<strong style={s.strong}>{value}</strong>{after}</>;
}

/** One setting on its own line: name and a plain sentence on the left, the box on the right, and what changed marked clearly. */
function Row({ it, d, dirty, error, conflict, quiet, onChange }: { it: SettingView; d: Draft | undefined; dirty: boolean; error?: string; conflict?: string; quiet?: boolean; onChange: (d: Draft) => void }) {
  const id = `f-${it.key}`;
  const draft = d ?? draftOf(it);
  return (
    <div style={{ ...s.row, ...(dirty ? s.rowDirty : {}) }}>
      {dirty && <span style={s.bar3} />}
      <div style={{ flex: '1 1 260px', minWidth: 0 }}>
        <label htmlFor={it.type === 'range' ? `${id}-min` : id} style={s.label}>
          {it.label}
          {it.risk && !quiet && <span style={s.tag}>{it.risk === 'fairness' ? 'affects fairness' : 'affects money'}</span>}
        </label>
        <p style={s.effect}>{it.effect ? <Effect text={it.effect} value={shownDraft(it, draft)} /> : it.help}</p>
        {conflict && <p style={{ ...s.effect, color: 'var(--warn-fg)', fontSize: 13 }}>{conflict}</p>}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {dirty && <span style={s.chip}>{formatValue(it.value, it)} → {shownDraft(it, draft)}</span>}
          <Control it={it} id={id} d={draft} dirty={dirty} bad={!!error} onChange={onChange} />
          <span style={s.unit}>{unitLabel(it)}</span>
        </div>
        {!it.isDefault && <button type="button" style={s.reset} onClick={() => onChange(draftOf(it, it.default))}>↺ Back to default ({formatValue(it.default, it)})</button>}
        {error && <p role="alert" style={s.err}>{error}</p>}
      </div>
    </div>
  );
}

function Control({ it, id, d, dirty, bad, onChange }: { it: SettingView; id: string; d: Draft; dirty: boolean; bad: boolean; onChange: (d: Draft) => void }) {
  const k = scaleOf(it);
  const look = { ...s.field, ...(dirty ? s.fieldDirty : {}), ...(bad ? s.fieldBad : {}) };
  if (it.type === 'enum' && typeof d === 'string') {
    return <select id={id} value={d} onChange={(e) => onChange(e.target.value)} style={{ ...look, textAlign: 'left', width: 170 }}>{(it.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}</select>;
  }
  if (it.type === 'bool' && typeof d === 'boolean') return <input id={id} type="checkbox" checked={d} onChange={(e) => onChange(e.target.checked)} />;
  if (it.type === 'text' && typeof d === 'string') return <input id={id} type="text" value={d} maxLength={it.maxLength} onChange={(e) => onChange(e.target.value)} style={{ ...look, textAlign: 'left', width: 260 }} />;
  if (it.type === 'range' && typeof d === 'object') {
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
        <input id={`${id}-min`} aria-label={`${it.label}, lowest`} type="number" value={d.min} onChange={(e) => onChange({ ...d, min: e.target.value })} style={{ ...look, width: 74 }} />
        <span style={s.unit}>to</span>
        <input aria-label={`${it.label}, highest`} type="number" value={d.max} onChange={(e) => onChange({ ...d, max: e.target.value })} style={{ ...look, width: 74 }} />
      </span>
    );
  }
  return <input id={id} type="number" value={typeof d === 'string' ? d : ''} min={it.min !== undefined ? it.min / k : undefined} max={it.max !== undefined ? it.max / k : undefined} step={it.step ? it.step / k : 'any'} onChange={(e) => onChange(e.target.value)} style={{ ...look, width: 96 }} />;
}

/** Settings that are rarely touched, kept shut under their group. */
function Fine({ items, open, onToggle, children }: { items: SettingView[]; open: boolean; onToggle: () => void; children: React.ReactNode }) {
  const away = items.filter((i) => !i.isDefault).length;
  return (
    <div style={{ borderTop: '1px solid var(--line)', margin: '0 -20px' }}>
      <button type="button" style={s.fold} onClick={onToggle} aria-expanded={open}>
        <span><span style={s.label}>Fine tuning</span><span style={{ ...s.foldHint, display: 'block' }}>{items.length} settings · {away === 0 ? 'all at their defaults' : `${away} changed from the default`}</span></span>
        <span style={{ color: 'var(--accent)', fontSize: 13 }}>{open ? 'Hide ▴' : 'Show ▾'}</span>
      </button>
      {open && <div style={{ padding: '0 20px' }}>{children}</div>}
    </div>
  );
}

/** Many games, the same few settings: one table, closed while nothing in it is unusual, with a row that sets every game at once. */
function GameTable({ t, drafts, changed, errors, open, onToggle, onChange, onAll }: {
  t: TableBlock; drafts: Drafts; changed: string[]; errors: Record<string, string>; open: boolean; onToggle: () => void;
  onChange: (k: string, d: Draft) => void; onAll: (keys: string[], d: Draft) => void;
}) {
  const sum = tableSummary(t);
  const forced = t.games.some((r) => Object.values(r.cells).some((c) => changed.includes(c.key)));
  return (
    <section style={s.cardClosed} aria-label={t.name}>
      <button type="button" style={s.fold} onClick={onToggle} disabled={forced} aria-expanded={open}>
        <span>
          <span style={{ ...s.h2, display: 'block', margin: 0 }}>{t.name}</span>
          <span style={{ ...s.foldHint, display: 'block' }}>{sum.games} games · {sum.away === 0 && sum.allSame ? `all at the default: ${sum.line}` : sum.away === 0 ? 'all at their defaults' : `${sum.away} value${sum.away === 1 ? '' : 's'} changed from the default`}</span>
        </span>
        <span style={{ color: 'var(--accent)', fontSize: 13, whiteSpace: 'nowrap' }}>{open ? 'Hide ▴' : 'Edit per game ▾'}</span>
      </button>
      {open && (
        <div style={{ padding: '0 20px 16px' }}>
          {t.about && <p style={{ ...s.muted, margin: '0 0 10px' }}>{t.about}</p>}
          <table style={{ width: '100%', maxWidth: 620, borderCollapse: 'collapse' }}>
            <thead><tr><th style={{ ...s.th, textAlign: 'left', paddingLeft: 0 }}>Game</th>{t.cols.map((c) => <th key={c} style={s.th}>{c}</th>)}</tr></thead>
            <tbody>
              <tr style={{ background: 'var(--soft)' }}>
                <td style={{ ...s.tdGame, paddingLeft: 8 }}>All games</td>
                {t.cols.map((c) => {
                  const cells = t.games.map((r) => r.cells[c]);
                  const vals = new Set(cells.map((x) => (typeof drafts[x.key] === 'string' ? (drafts[x.key] as string) : '?')));
                  return (
                    <td key={c} style={s.td}>
                      <input aria-label={`${c}, every game`} type="number" value={vals.size === 1 ? [...vals][0] : ''} placeholder="mixed" onChange={(e) => onAll(cells.map((x) => x.key), e.target.value)} style={{ ...s.field, width: 84 }} />{' '}
                      <span style={s.unit}>{unitLabel(cells[0])}</span>
                    </td>
                  );
                })}
              </tr>
              {t.games.map((r) => {
                const rowDirty = Object.values(r.cells).some((c) => changed.includes(c.key));
                return (
                  <tr key={r.game} style={rowDirty ? { background: 'var(--accent-bg)' } : undefined}>
                    <td style={{ ...s.tdGame, ...(rowDirty ? { color: 'var(--accent)', fontWeight: 600 } : {}) }}>{gameName(r.game)}</td>
                    {t.cols.map((c) => {
                      const cell = r.cells[c];
                      const dirty = changed.includes(cell.key);
                      return (
                        <td key={c} style={s.td}>
                          {dirty && <span style={{ ...s.chip, marginRight: 6 }}>was {formatValue(cell.value, cell)}</span>}
                          <input aria-label={`${gameName(r.game)}: ${c}`} type="number" value={typeof drafts[cell.key] === 'string' ? (drafts[cell.key] as string) : ''}
                            min={cell.min !== undefined ? cell.min / scaleOf(cell) : undefined} max={cell.max !== undefined ? cell.max / scaleOf(cell) : undefined} step={cell.step ? cell.step / scaleOf(cell) : 'any'}
                            onChange={(e) => onChange(cell.key, e.target.value)} style={{ ...s.field, width: 84, ...(dirty ? s.fieldDirty : {}), ...(errors[cell.key] ? s.fieldBad : {}) }} />{' '}
                          <span style={s.unit}>{unitLabel(cell)}</span>
                          {errors[cell.key] && <p role="alert" style={s.err}>{errors[cell.key]}</p>}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
