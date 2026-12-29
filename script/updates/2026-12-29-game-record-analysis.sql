-- Game review: where the bots service's per-move ratings are kept. Safe to run more than once; run it in the Supabase SQL editor.
alter table game_records add column if not exists analysis jsonb;
