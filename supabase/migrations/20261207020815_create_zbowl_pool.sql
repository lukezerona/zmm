create table public.zbowl_seasons (
  season_key text primary key,
  season_year integer not null check (season_year between 1900 and 2200),
  label text not null check (char_length(label) between 1 and 120),
  is_practice boolean not null default false,
  published boolean not null default false,
  entries_lock_at timestamptz not null
);

create table public.zbowl_games (
  season_key text not null references public.zbowl_seasons(season_key) on delete cascade,
  game_key text not null,
  espn_event_id text,
  title text not null,
  kickoff_at timestamptz not null,
  broadcast text,
  venue text,
  round_number integer not null check (round_number between 0 and 8),
  sort_order integer not null check (sort_order >= 0),
  top_team jsonb,
  bottom_team jsonb,
  top_from text,
  bottom_from text,
  is_championship boolean not null default false,
  status text not null default 'scheduled' check (status in ('scheduled','live','final','canceled')),
  winner_team_id text,
  total_score integer check (total_score >= 0),
  primary key (season_key, game_key),
  unique (season_key, espn_event_id),
  foreign key (season_key, top_from) references public.zbowl_games(season_key, game_key) deferrable initially deferred,
  foreign key (season_key, bottom_from) references public.zbowl_games(season_key, game_key) deferrable initially deferred,
  check ((top_team is not null) <> (top_from is not null)),
  check ((bottom_team is not null) <> (bottom_from is not null)),
  check (top_from is distinct from game_key and bottom_from is distinct from game_key),
  check (top_from is null or bottom_from is null or top_from <> bottom_from),
  check (top_team is null or (jsonb_typeof(top_team) = 'object' and nullif(top_team->>'id', '') is not null and nullif(top_team->>'name', '') is not null)),
  check (bottom_team is null or (jsonb_typeof(bottom_team) = 'object' and nullif(bottom_team->>'id', '') is not null and nullif(bottom_team->>'name', '') is not null)),
  check (top_team is null or bottom_team is null or top_team->>'id' <> bottom_team->>'id'),
  check (round_number > 0 or (top_from is null and bottom_from is null and not is_championship))
);

create unique index zbowl_one_championship on public.zbowl_games(season_key) where is_championship;
create index zbowl_games_top_from_idx on public.zbowl_games(season_key, top_from) where top_from is not null;
create index zbowl_games_bottom_from_idx on public.zbowl_games(season_key, bottom_from) where bottom_from is not null;

create table public.zbowl_entries (
  id uuid primary key default gen_random_uuid(),
  season_key text not null references public.zbowl_seasons(season_key),
  user_id uuid default auth.uid() references auth.users(id) on delete set null,
  display_name text not null check (char_length(btrim(display_name)) between 1 and 60),
  picks jsonb not null default '{}'::jsonb check (jsonb_typeof(picks) = 'object'),
  tiebreaker_total integer check (tiebreaker_total >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index zbowl_entry_name_per_account on public.zbowl_entries(user_id, season_key, lower(display_name));
create index zbowl_entries_season_idx on public.zbowl_entries(season_key);

alter table public.zbowl_seasons enable row level security;
alter table public.zbowl_games enable row level security;
alter table public.zbowl_entries enable row level security;

revoke all on public.zbowl_seasons, public.zbowl_games, public.zbowl_entries from public, anon, authenticated;
grant select on public.zbowl_seasons, public.zbowl_games, public.zbowl_entries to authenticated;
grant insert (season_key, display_name, picks, tiebreaker_total) on public.zbowl_entries to authenticated;
grant update (display_name, picks, tiebreaker_total) on public.zbowl_entries to authenticated;

create policy zbowl_seasons_read_published on public.zbowl_seasons for select to authenticated
  using (published);

create policy zbowl_games_read_published on public.zbowl_games for select to authenticated
  using (season_key in (select s.season_key from public.zbowl_seasons s where s.published));

create policy zbowl_entries_read_own on public.zbowl_entries for select to authenticated
  using (user_id = (select auth.uid()));

create policy zbowl_entries_insert_own_before_lock on public.zbowl_entries for insert to authenticated
  with check (
    user_id = (select auth.uid()) and
    season_key in (select s.season_key from public.zbowl_seasons s where s.published and s.entries_lock_at > (select statement_timestamp()))
  );

create policy zbowl_entries_update_own_before_lock on public.zbowl_entries for update to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid()) and
    season_key in (select s.season_key from public.zbowl_seasons s where s.published and s.entries_lock_at > (select statement_timestamp()))
  );

create function public.zbowl_validate_entry()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_lock_at timestamptz;
begin
  select s.entries_lock_at into v_lock_at
  from public.zbowl_seasons as s
  where s.season_key = new.season_key and s.published;

  -- Use the actual DB clock as well as RLS so a blocked update can't cross kickoff.
  if v_lock_at is null or clock_timestamp() >= v_lock_at then
    raise exception 'Z-Bowl picks are locked.' using errcode = '23514';
  end if;

  new.display_name := btrim(new.display_name);
  if jsonb_typeof(new.picks) is distinct from 'object' or octet_length(new.picks::text) > 32768 then
    raise exception 'Invalid picks.' using errcode = '23514';
  end if;

  if exists (
    select 1
    from jsonb_each(new.picks) as pick(game_key, team)
    left join public.zbowl_games as g
      on g.season_key = new.season_key and g.game_key = pick.game_key
    where g.game_key is null
      or jsonb_typeof(pick.team) <> 'string'
      or not (
        pick.team = coalesce(g.top_team->'id', new.picks->g.top_from, 'null'::jsonb)
        or pick.team = coalesce(g.bottom_team->'id', new.picks->g.bottom_from, 'null'::jsonb)
      )
  ) then
    raise exception 'A pick does not match the teams that can advance to this game.' using errcode = '23514';
  end if;

  new.updated_at := clock_timestamp();
  return new;
end;
$$;

revoke all on function public.zbowl_validate_entry() from public, anon, authenticated;
create trigger zbowl_validate_entry before insert or update on public.zbowl_entries
for each row execute function public.zbowl_validate_entry();
