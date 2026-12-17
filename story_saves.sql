-- =====================================================================
-- Contrail: Supabase table for STORY MODE SAVES
-- Run this once AFTER schema.sql:
--   Supabase dashboard -> SQL Editor -> New query -> paste -> Run.
-- It is safe to run again (it only creates what is missing).
-- =====================================================================

-- 1) One row per player per save slot (3 slots per account) -------------
create table if not exists public.story_saves (
  username    text        not null references public.accounts(username) on delete cascade,
  slot        smallint    not null check (slot between 1 and 3),
  name        text        not null default 'Pilot',   -- save-slot name chosen by the player
  data        jsonb       not null default '{}'::jsonb, -- chapter, done list, best times, settings
  updated_at  timestamptz not null default now(),
  primary key (username, slot)
);

create index if not exists story_saves_username_idx on public.story_saves (username);

-- 2) Keep updated_at honest if a save is written straight from SQL ------
create or replace function public.story_saves_touch()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists story_saves_touch on public.story_saves;
create trigger story_saves_touch
  before insert or update on public.story_saves
  for each row execute function public.story_saves_touch();

-- 3) Lock everything down ----------------------------------------------
-- Saves are private: only the game server (secret service_role key) reads or
-- writes them. The server always takes the username from the signed session
-- token, never from the request body, so one player can never open another
-- player's saves. No policy is created, so the public "anon" key gets nothing.
alter table public.story_saves enable row level security;
revoke all on public.story_saves from anon, authenticated;
