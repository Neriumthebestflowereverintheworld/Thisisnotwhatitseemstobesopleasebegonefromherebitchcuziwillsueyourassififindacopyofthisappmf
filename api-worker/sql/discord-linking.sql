-- Discord account linking (Settings → Connections → Discord).
-- Run this once in the Supabase SQL editor; it is idempotent and can also be
-- applied by re-running schema.sql, which contains the same definitions.

create table if not exists public.discord_links (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  discord_id text not null unique,
  username text not null,
  avatar_url text,
  access_token text,
  refresh_token text,
  token_expires_at timestamptz,
  linked_at timestamptz not null default now()
);

create table if not exists public.discord_link_sessions (
  id text primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  state text not null unique,
  status text not null default 'pending'
    check (status in ('pending', 'linked', 'error')),
  message text,
  expires_at timestamptz not null,
  discord_id text,
  username text,
  created_at timestamptz not null default now()
);

create index if not exists discord_link_sessions_user_idx
  on public.discord_link_sessions(user_id, created_at desc);

-- Only the Worker (service role) touches these tables.
alter table public.discord_links enable row level security;
alter table public.discord_link_sessions enable row level security;

grant select, insert, update, delete on
  public.discord_links,
  public.discord_link_sessions
to service_role;

revoke all on
  public.discord_links,
  public.discord_link_sessions
from anon, authenticated;
