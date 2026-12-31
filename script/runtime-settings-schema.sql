-- Runtime settings (docs/notes/runtime-settings.md). NOT APPLIED to any database yet: run it once, by hand, when the owner says so.
-- It is a separate file from gaas-schema.sql on purpose, so applying it never drags other uncommitted schema changes along.

create table if not exists runtime_settings (
  key         text        primary key,
  value       jsonb       not null,
  updated_by  text        not null,
  updated_at  timestamptz not null default now()
);

create table if not exists runtime_settings_audit (
  id          bigserial   primary key,
  key         text        not null,
  old_value   jsonb,
  new_value   jsonb,
  changed_by  text        not null,
  changed_at  timestamptz not null default now(),
  note        text
);
create index if not exists runtime_settings_audit_key_idx on runtime_settings_audit (key, id desc);

alter table runtime_settings       enable row level security;
alter table runtime_settings_audit enable row level security;
grant all on runtime_settings       to service_role;
grant all on runtime_settings_audit to service_role;
grant usage, select on sequence runtime_settings_audit_id_seq to service_role;

-- Saves every change and its audit entry in one transaction, or none. p_changes is a JSON array of
-- { key, delete, value, oldValue, expectedUpdatedAt }. expectedUpdatedAt is what the caller saw for the key (null = no row);
-- a different answer is a conflict and nothing is saved. Saves are taken one at a time so two cannot interleave.
create or replace function save_runtime_settings(p_changes jsonb, p_changed_by text, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c         jsonb;
  k         text;
  cur       timestamptz;
  exp       timestamptz;
  conflicts text[] := '{}';
begin
  perform pg_advisory_xact_lock(hashtext('runtime_settings'));

  for c in select * from jsonb_array_elements(p_changes) loop
    k   := c->>'key';
    exp := nullif(c->>'expectedUpdatedAt', '')::timestamptz;
    select updated_at into cur from runtime_settings where key = k;
    if (cur is null and exp is not null) or (cur is not null and (exp is null or cur <> exp)) then
      conflicts := conflicts || k;
    end if;
  end loop;

  if array_length(conflicts, 1) > 0 then
    return jsonb_build_object('ok', false, 'conflicts', to_jsonb(conflicts));
  end if;

  for c in select * from jsonb_array_elements(p_changes) loop
    k := c->>'key';
    if (c->>'delete')::boolean then
      delete from runtime_settings where key = k;
    else
      insert into runtime_settings (key, value, updated_by, updated_at)
      values (k, c->'value', p_changed_by, now())
      on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
    end if;
    insert into runtime_settings_audit (key, old_value, new_value, changed_by, note)
    values (k, c->'oldValue', case when (c->>'delete')::boolean then null else c->'value' end, p_changed_by, p_note);
  end loop;

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function save_runtime_settings(jsonb, text, text) from public;
grant execute on function save_runtime_settings(jsonb, text, text) to service_role;
