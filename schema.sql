-- =====================================================================
-- Contrail: Supabase tables for ACCOUNTS and WEBSITE TRAFFIC
-- Run this once: Supabase dashboard -> SQL Editor -> New query -> paste -> Run.
-- It is safe to run again (it only creates what is missing).
-- =====================================================================

-- 1) Player accounts ---------------------------------------------------
create table if not exists public.accounts (
  username            text primary key,
  username_lower      text not null unique,            -- stops "Viper" and "viper" both existing
  salt                text not null,                   -- password hashing (scrypt) - never a plain password
  hash                text not null,
  is_dev              boolean not null default false,  -- developer-type account (perks still need the developer password at login)
  xp                  integer not null default 0,
  streak              integer not null default 0,      -- current daily-challenge streak
  best_streak         integer not null default 0,
  last_daily          date,
  best_endless        integer not null default 0,      -- best Endless Run score
  best_endless_gates  integer not null default 0,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

-- 2) Website traffic: one row per visitor per page per 30 minutes ------
create table if not exists public.page_views (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  day         date not null default ((now() at time zone 'utc')::date),
  path        text not null,        -- '/' (the game) or '/legal'
  visitor     text not null,        -- anonymous one-way code that changes every day (no IP address is stored)
  referrer    text,                 -- site the visitor came from (domain only)
  device      text,                 -- 'mobile' or 'desktop'
  country     text                  -- 2-letter code, only if your host provides it (e.g. Cloudflare)
);
create index if not exists page_views_day_idx on public.page_views (day);

-- 3) Ready-made traffic numbers (open these in Table Editor) -----------
create or replace view public.traffic_daily with (security_invoker = true) as
  select day,
         count(*)::int                                   as visits,
         count(distinct visitor)::int                    as unique_visitors,
         (count(*) filter (where device = 'mobile'))::int as mobile_visits,
         (count(*) filter (where path = '/'))::int        as game_page_visits
  from public.page_views
  group by day
  order by day desc;

create or replace view public.traffic_referrers with (security_invoker = true) as
  select coalesce(referrer, '(direct / unknown)') as source,
         count(*)::int as visits,
         count(distinct visitor)::int as unique_visitors
  from public.page_views
  where day >= (now() at time zone 'utc')::date - 30
  group by 1
  order by visits desc;

create or replace view public.signups_daily with (security_invoker = true) as
  select (created_at at time zone 'utc')::date as day,
         count(*)::int as new_accounts
  from public.accounts
  group by 1
  order by 1 desc;

-- 4) Lock everything down ----------------------------------------------
-- Only the game server (using the secret service_role key) may read or write these.
-- Nobody using the public "anon" key can see accounts or password hashes.
alter table public.accounts   enable row level security;
alter table public.page_views enable row level security;
revoke all on public.accounts, public.page_views,
              public.traffic_daily, public.traffic_referrers, public.signups_daily
  from anon, authenticated;
