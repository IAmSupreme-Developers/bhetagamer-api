'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AuditEntry, SettingView } from '@/lib/settings/types';
import { ApiFail, loadAudit, loadSettings, saveSettings } from '../_lib/client';
import {
  buildChanges, changedKeys, describeError, draftOf, formatValue, groupsOf, makeDrafts, noteNeeded,
  type Draft, type Drafts,
} from '../_lib/draft';
import { s } from './styles';

const KEY_STORE = 'beta_gamer_owner_key';   // sessionStorage: gone when the tab closes, never saved to disk
const NAME_STORE = 'beta_gamer_owner_name';

type Notice = { kind: 'ok' | 'error' | 'warn'; text: string } | null;

export function SettingsPage() {
  const [key, setKey] = useState<string | null>(null);
  const [keyText, setKeyText] = useState('');
  const [signInError, setSignInError] = useState('');
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);

  const [list, setList] = useState<SettingView[]>([]);
  const [drafts, setDrafts] = useState<Drafts>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [conflicted, setConflicted] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [name, setName] = useState('owner');
  const [notice, setNotice] = useState<Notice>(null);
  const [audit, setAudit] = useState<AuditEntry[] | null>(null);

  const signOut = useCallback((why = '') => {
    try { sessionStorage.removeItem(KEY_STORE); } catch { /* storage unavailable: nothing to clear */ }
    setKey(null); setList([]); setDrafts({}); setAudit(null); setNotice(null); setSignInError(why);
  }, []);

  const load = useCallback(async (k: string) => {
    const [cfg, log] = await Promise.all([loadSettings(k), loadAudit(k).catch(() => null)]);
    setList(cfg.settings);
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
  const groups = useMemo(() => groupsOf(list), [list]);

  const setDraft = (k: string, d: Draft) => { setDrafts((cur) => ({ ...cur, [k]: d })); setFieldErrors((cur) => { const { [k]: _gone, ...rest } = cur; return rest; }); };

  function discard() {
    setDrafts(makeDrafts(list)); setFieldErrors({}); setConflicted({}); setNote(''); setNotice(null);
  }

  async function save() {
    if (!key) return;
    const who = name.trim();
    if (!who) { setNotice({ kind: 'error', text: 'Say who is making the change (the name box above).' }); return; }
    const built = buildChanges(list, drafts);
    if (Object.keys(built.errors).length) { setFieldErrors(built.errors); setNotice({ kind: 'error', text: 'Some fields are empty or not numbers. Nothing was saved.' }); return; }
    if (needsNote && !note.trim()) { setNotice({ kind: 'error', text: 'Write a short reason in the note: some of these settings change how fair a game is.' }); return; }
    setBusy(true); setNotice(null); setFieldErrors({}); setConflicted({});
    try {
      sessionStorage.setItem(NAME_STORE, who);
    } catch { /* not remembered: fine */ }
    try {
      const out = await saveSettings(key, { changes: built.changes, changedBy: who, ...(note.trim() ? { note: note.trim() } : {}) });
      setList(out.settings); setDrafts(makeDrafts(out.settings)); setNote('');
      setNotice({ kind: 'ok', text: out.changed.length ? `Saved ${out.changed.length} setting${out.changed.length === 1 ? '' : 's'}. Matches that start from now use them.` : 'Nothing was different, so nothing was saved.' });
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
          says[k] = row?.updatedBy ? `Changed by ${row.updatedBy} since you opened this page. It now shows what they saved; your edit for it was dropped.` : 'Changed since you opened this page. It now shows what is saved; your edit for it was dropped.';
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
        <form onSubmit={signIn} style={{ ...s.card, maxWidth: 420, margin: '10vh auto 0' }}>
          <h1 style={s.h1}>Runtime settings</h1>
          <p style={s.muted}>Enter the owner (live) API key. It stays in this tab only and is sent to this server.</p>
          <label htmlFor="owner-key" style={s.label}>Owner key</label>
          <input id="owner-key" type="password" autoComplete="off" value={keyText} onChange={(e) => setKeyText(e.target.value)} style={s.input} disabled={!ready || busy} />
          <p role="alert" style={{ ...s.error, minHeight: 20 }}>{signInError}</p>
          <button type="submit" style={{ ...s.primary, ...(!ready || busy ? s.off : {}) }} disabled={!ready || busy}>{busy ? 'Checking…' : 'Continue'}</button>
        </form>
      </main>
    );
  }

  // ── signed in ────────────────────────────────────────────────────────────────
  return (
    <main style={s.page}>
      <header style={s.header}>
        <div>
          <h1 style={s.h1}>Runtime settings</h1>
          <p style={s.muted}>Changes reach this server within about 10 seconds. Matches already running keep the values they started with.</p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
          <div>
            <label htmlFor="who" style={s.label}>Changing as</label>
            <input id="who" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} style={{ ...s.input, width: 140 }} />
          </div>
          <button type="button" style={s.button} onClick={() => signOut()}>Sign out</button>
        </div>
      </header>

      {groups.map((g) => (
        <section key={g.name} style={s.card} aria-labelledby={`g-${g.name}`}>
          <h2 id={`g-${g.name}`} style={s.h2}>{g.name}</h2>
          {g.items.map((it) => (
            <Row key={it.key} it={it} draft={drafts[it.key]} dirty={changed.includes(it.key)}
              error={fieldErrors[it.key]} conflict={conflicted[it.key]} onChange={(d) => setDraft(it.key, d)} />
          ))}
        </section>
      ))}

      <section style={s.bar} aria-label="Save">
        {notice && <p role="status" style={{ ...s.notice, ...(notice.kind === 'ok' ? s.ok : notice.kind === 'warn' ? s.warn : s.errorBox), flexBasis: '100%', margin: 0 }}>{notice.text}</p>}
        <div style={{ flex: 1, minWidth: 240 }}>
          <label htmlFor="note" style={s.label}>Note {needsNote ? '(required for these changes)' : '(optional)'}</label>
          <input id="note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="Why, for the history" style={{ ...s.input, width: '100%' }} />
        </div>
        <span style={s.muted} aria-live="polite">{changed.length ? `${changed.length} field${changed.length === 1 ? '' : 's'} changed, not saved` : 'No changes'}</span>
        <button type="button" style={{ ...s.button, ...(busy || !changed.length ? s.off : {}) }} onClick={discard} disabled={busy || !changed.length}>Discard</button>
        <button type="button" style={{ ...s.primary, ...(busy || !changed.length ? s.off : {}) }} onClick={save} disabled={busy || !changed.length}>{busy ? 'Saving…' : 'Save changes'}</button>
      </section>

      <section style={s.card} aria-labelledby="hist">
        <h2 id="hist" style={s.h2}>Recent changes</h2>
        {audit === null && <p style={s.muted}>The history could not be loaded.</p>}
        {audit && audit.length === 0 && <p style={s.muted}>Nothing has been changed yet.</p>}
        {audit && audit.map((e) => {
          const def = list.find((x) => x.key === e.key);
          return (
            <p key={e.id} style={s.logRow}>
              <strong>{def?.label ?? e.key}</strong>{' '}
              <span style={s.muted}>{formatValue(e.oldValue, def?.unit)} → {e.newValue === null ? 'back to default' : formatValue(e.newValue, def?.unit)}</span>
              <br />
              <span style={s.small}>{e.changedBy} · {new Date(e.changedAt).toLocaleString()}{e.note ? ` · ${e.note}` : ''}</span>
            </p>
          );
        })}
      </section>
    </main>
  );
}

function Row({ it, draft, dirty, error, conflict, onChange }: {
  it: SettingView; draft: Draft | undefined; dirty: boolean; error?: string; conflict?: string; onChange: (d: Draft) => void;
}) {
  const id = `f-${it.key}`;
  const d = draft ?? draftOf(it);
  const unit = it.unit ? { '%': '%', x: '×', ms: 'ms', s: 's' }[it.unit] : '';
  const reset = () => onChange(draftOf(it, it.default));
  return (
    <div style={{ ...s.row, ...(dirty ? s.rowDirty : {}) }}>
      <div style={{ flex: '1 1 260px', minWidth: 0 }}>
        <label htmlFor={it.type === 'range' ? `${id}-min` : id} style={s.fieldLabel}>{it.label}</label>
        <p style={s.small}>
          {it.help} <span style={s.tag}>{it.appliesTo === 'next-match' ? 'next match' : it.appliesTo === 'next-read' ? 'within 10 s' : 'live'}</span>
          {it.risk && <span style={{ ...s.tag, ...s.tagRisk }}>{it.risk === 'fairness' ? 'affects fairness' : 'affects money'}</span>}
        </p>
        <p style={s.small}>
          Default {formatValue(it.default, it.unit)}
          {it.updatedBy && ` · saved by ${it.updatedBy}`}
          {!it.isDefault && <> · <button type="button" style={s.link} onClick={reset}>Use the default</button></>}
        </p>
      </div>
      <div style={{ flex: '0 1 280px' }}>
        {(it.type === 'int' || it.type === 'number') && typeof d === 'string' && (
          <span style={s.inline}><input id={id} type="number" inputMode="decimal" value={d} min={it.min} max={it.max} step={it.step ?? (it.type === 'int' ? 1 : 'any')} onChange={(e) => onChange(e.target.value)} style={{ ...s.input, width: 130 }} aria-describedby={`${id}-msg`} />{unit && <span style={s.muted}>{unit}</span>}</span>
        )}
        {it.type === 'range' && typeof d === 'object' && (
          <span style={s.inline}>
            <input id={`${id}-min`} aria-label={`${it.label}, lowest`} type="number" value={d.min} min={it.min} max={it.max} step={it.step ?? 'any'} onChange={(e) => onChange({ ...d, min: e.target.value })} style={{ ...s.input, width: 84 }} aria-describedby={`${id}-msg`} />
            <span style={s.muted}>to</span>
            <input id={`${id}-max`} aria-label={`${it.label}, highest`} type="number" value={d.max} min={it.min} max={it.max} step={it.step ?? 'any'} onChange={(e) => onChange({ ...d, max: e.target.value })} style={{ ...s.input, width: 84 }} aria-describedby={`${id}-msg`} />
            {unit && <span style={s.muted}>{unit}</span>}
          </span>
        )}
        {it.type === 'enum' && typeof d === 'string' && (
          <select id={id} value={d} onChange={(e) => onChange(e.target.value)} style={{ ...s.input, width: 180 }} aria-describedby={`${id}-msg`}>
            {(it.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        )}
        {it.type === 'bool' && typeof d === 'boolean' && (
          <input id={id} type="checkbox" checked={d} onChange={(e) => onChange(e.target.checked)} aria-describedby={`${id}-msg`} />
        )}
        {it.type === 'text' && typeof d === 'string' && (
          <input id={id} type="text" value={d} maxLength={it.maxLength} onChange={(e) => onChange(e.target.value)} style={{ ...s.input, width: '100%' }} aria-describedby={`${id}-msg`} />
        )}
        <p id={`${id}-msg`} role={error ? 'alert' : undefined} style={{ ...s.small, color: error ? 'var(--bad)' : conflict ? 'var(--warn-text)' : undefined, minHeight: 16 }}>{error ?? conflict ?? ''}</p>
      </div>
    </div>
  );
}
