import type { AuditEntry, SettingValue, SettingView } from '@/lib/settings/types';

/** A failed call: `status` 0 means the server could not be reached. */
export class ApiFail extends Error {
  constructor(readonly status: number, readonly body: unknown) { super(`HTTP ${status}`); }
}

async function call<T>(key: string, path: string, init?: { method: string; body?: unknown }): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: init?.method ?? 'GET',
      cache: 'no-store',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new ApiFail(0, null);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new ApiFail(res.status, body);
  return body as T;
}

export const loadSettings = (key: string) => call<{ settings: SettingView[]; storeError?: string }>(key, '/v1/settings');

export const loadAudit = (key: string, limit = 20) => call<{ entries: AuditEntry[] }>(key, `/v1/settings/audit?limit=${limit}`);

export const saveSettings = (
  key: string,
  req: { changes: Record<string, { value: SettingValue; expectedUpdatedAt: string | null }>; changedBy: string; note?: string },
) => call<{ ok: true; changed: string[]; settings: SettingView[] }>(key, '/v1/settings', { method: 'PATCH', body: req });
