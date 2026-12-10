-- Keep this history even when the commissioner deletes a bracket.
create table public.commissioner_pick_edits (
  id uuid primary key default gen_random_uuid(),
  pool text not null check (pool in ('zmm','z-bowl')),
  bracket_id uuid not null,
  matchup_key text not null,
  actual_game_id text not null,
  pick_id text not null,
  actor_user_id uuid not null,
  game_starts_at timestamptz not null,
  created_at timestamptz not null default clock_timestamp()
);
create index commissioner_pick_edits_bracket_idx on public.commissioner_pick_edits (pool, bracket_id, created_at desc);
alter table public.commissioner_pick_edits enable row level security;
revoke all on public.commissioner_pick_edits from public, anon, authenticated, service_role;
grant select, insert on public.commissioner_pick_edits to service_role;

create or replace function public.zbowl_validate_entry()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_lock_at timestamptz;
  v_late_key text := current_setting('zerona.missing_pick_key', true);
  v_commissioner_fill boolean := false;
begin
  select s.entries_lock_at into v_lock_at
  from public.zbowl_seasons as s
  where s.season_key = new.season_key and s.published;

  if tg_op = 'UPDATE' and current_user = 'service_role' and v_late_key <> ''
    and current_setting('zerona.missing_pick_entry', true) = old.id::text then
    v_commissioner_fill := not (old.picks ? v_late_key) and new.picks ? v_late_key
      and (new.picks - v_late_key) = old.picks
      and (to_jsonb(new) - 'picks') = (to_jsonb(old) - 'picks');
  end if;

  if v_lock_at is null or (clock_timestamp() >= v_lock_at and not v_commissioner_fill) then
    raise exception 'Z-Bowl picks are locked.' using errcode = '23514';
  end if;

  new.display_name := btrim(new.display_name);
  if jsonb_typeof(new.picks) is distinct from 'object' or octet_length(new.picks::text) > 32768 then
    raise exception 'Invalid picks.' using errcode = '23514';
  end if;

  if exists (
    select 1 from jsonb_each(new.picks) as pick(game_key, team)
    left join public.zbowl_games as g on g.season_key = new.season_key and g.game_key = pick.game_key
    where g.game_key is null or jsonb_typeof(pick.team) <> 'string'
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

-- Only the server API (which verifies the staff member with Supabase Auth)
-- can call this. It determines the canonical ESPN game and bracket-path
-- candidates; the transaction rechecks that the blank and game still match.
create function public.fill_commissioner_missing_pick(
  p_pool text, p_entry_id uuid, p_matchup_key text, p_pick_id text, p_game_id text,
  p_expected_start timestamptz, p_expected_picks jsonb, p_actor_id uuid
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_bracket public.brackets%rowtype;
  v_entry public.zbowl_entries%rowtype;
  v_game public.espn_games%rowtype;
  v_bowl public.zbowl_games%rowtype;
  v_config public.espn_sync_config%rowtype;
  v_cutoff timestamptz;
  v_start timestamptz;
  v_region text;
  v_round integer;
  v_allowed boolean;
  v_button_index integer;
  v_top text;
  v_bottom text;
begin
  if p_actor_id is null or current_user <> 'service_role' then
    raise exception 'Commissioner server access required.' using errcode = '42501';
  end if;
  if p_entry_id is null or p_expected_start is null
    or coalesce(length(p_matchup_key), 0) not between 1 and 120
    or coalesce(length(p_pick_id), 0) not between 1 and 120
    or coalesce(length(p_game_id), 0) not between 1 and 120
    or jsonb_typeof(p_expected_picks) is distinct from 'object' then
    raise exception 'Invalid missing pick.' using errcode = '23514';
  end if;

  if p_pool = 'z-bowl' then
    select * into v_entry from public.zbowl_entries where id = p_entry_id for update;
    if not found or v_entry.user_id is null or v_entry.picks ? p_matchup_key
      or v_entry.picks is distinct from p_expected_picks then
      raise exception 'This bracket changed or the pick is not blank.' using errcode = '23514';
    end if;
    select entries_lock_at into v_cutoff from public.zbowl_seasons where season_key = v_entry.season_key and published for share;
    if not found or v_cutoff > clock_timestamp() or exists (
      select 1 from public.zbowl_games where season_key = v_entry.season_key and is_championship and status = 'final'
    ) then
      raise exception 'This bracket is not eligible for a late pick.' using errcode = '23514';
    end if;
    select * into v_bowl from public.zbowl_games where season_key = v_entry.season_key and game_key = p_game_id for share;
    if not found or v_bowl.game_key <> p_matchup_key or v_bowl.status <> 'scheduled'
      or v_bowl.espn_schedule_issue is not null then
      raise exception 'This game is not eligible.' using errcode = '23514';
    end if;
    v_start := v_bowl.kickoff_at;
    select winner_team_id into v_top from public.zbowl_games
      where season_key = v_entry.season_key and game_key = v_bowl.top_from and status = 'final' for share;
    select winner_team_id into v_bottom from public.zbowl_games
      where season_key = v_entry.season_key and game_key = v_bowl.bottom_from and status = 'final' for share;
    v_top := coalesce(v_bowl.top_team->>'id', v_top);
    v_bottom := coalesce(v_bowl.bottom_team->>'id', v_bottom);
    if v_top is null or v_bottom is null or v_top = v_bottom
      or not ((p_pick_id = v_top and p_pick_id is not distinct from coalesce(v_bowl.top_team->>'id', v_entry.picks->>v_bowl.top_from))
        or (p_pick_id = v_bottom and p_pick_id is not distinct from coalesce(v_bowl.bottom_team->>'id', v_entry.picks->>v_bowl.bottom_from))) then
      raise exception 'That team cannot be picked in this matchup.' using errcode = '23514';
    end if;
  elsif p_pool = 'zmm' then
    select * into v_bracket from public.brackets where id = p_entry_id for update;
    if not found or v_bracket.user_id is null or v_bracket.picks ? p_matchup_key
      or v_bracket.picks is distinct from p_expected_picks then
      raise exception 'This bracket changed or the pick is not blank.' using errcode = '23514';
    end if;
    select * into v_config from public.espn_sync_config where source = 'mens-college-basketball' for share;
    if not found or v_config.season_year <> v_bracket.season_year or v_config.lifecycle_override in ('setup','final')
      or exists (select 1 from public.espn_games where season_year = v_bracket.season_year and round_code = 'CHAMPIONSHIP' and completed) then
      raise exception 'This bracket is not eligible for a late pick.' using errcode = '23514';
    end if;
    select min(starts_at) into v_cutoff from public.espn_games where season_year = v_bracket.season_year and round_code = 'ROUND_OF_64'
      having count(*) >= 32;
    if v_config.lifecycle_override = 'picks_open' then v_cutoff := v_config.entry_deadline_override; end if;
    if v_cutoff is null or v_cutoff > clock_timestamp() then
      raise exception 'Entries are not locked.' using errcode = '23514';
    end if;
    select * into v_game from public.espn_games where espn_event_id = p_game_id and season_year = v_bracket.season_year for share;
    if not found or v_game.completed or v_game.status_state <> 'pre'
      or concat_ws(' ', v_game.status_description, v_game.status_detail) ~* 'cancel|postpon|\m(TBD|TBA)\M'
      or v_game.home_team_name ~* '^(TBD|TBA|to be determined)\M'
      or v_game.away_team_name ~* '^(TBD|TBA|to be determined)\M' then
      raise exception 'This game is not eligible.' using errcode = '23514';
    end if;
    v_start := v_game.starts_at;
    v_region := split_part(p_matchup_key,'-',1);
    v_round := case
      when p_matchup_key = 'championship' then 6
      when p_matchup_key ~ '^final-four-[01]$' then 5
      when p_matchup_key ~ '^(east|west|south|midwest)-r[1-4]-[0-7]$' then substring(p_matchup_key from '-r([1-4])-')::integer
      else 0 end;
    if v_round = 0 or v_game.round_number is distinct from v_round
      or (v_round <= 4 and v_game.region is distinct from v_region) then
      raise exception 'This matchup does not match the current schedule.' using errcode = '23514';
    end if;
    if v_round <= 4 then
      v_button_index := split_part(p_matchup_key,'-',3)::integer;
      if v_button_index >= 16 / (2 ^ v_round) then
        raise exception 'This matchup does not match the current schedule.' using errcode = '23514';
      end if;
      if v_round = 1 and
        (array_position(array[1,8,5,4,6,3,7,2], least(v_game.home_team_seed,v_game.away_team_seed)) - 1) is distinct from v_button_index then
        raise exception 'This matchup does not match the current schedule.' using errcode = '23514';
      end if;
    end if;
    v_allowed := p_pick_id in ('team:' || v_game.home_team_id, 'team:' || v_game.away_team_id)
      or exists (
        select 1 from public.espn_games play_in
        where play_in.season_year = v_game.season_year and play_in.round_code = 'PLAY_IN'
          and ((play_in.home_team_id in (v_game.home_team_id,v_game.away_team_id)
            and p_pick_id = concat('play-in:',play_in.region,':',play_in.home_team_seed))
          or (play_in.away_team_id in (v_game.home_team_id,v_game.away_team_id)
            and p_pick_id = concat('play-in:',play_in.region,':',play_in.away_team_seed)))
      );
    if v_allowed is distinct from true then
      raise exception 'That team is not playing in this matchup.' using errcode = '23514';
    end if;
  else
    raise exception 'Unknown pool.' using errcode = '23514';
  end if;

  if v_start is distinct from p_expected_start or v_start <= clock_timestamp() then
    raise exception 'This game has started or its scheduled start changed.' using errcode = '23514';
  end if;

  if p_pool = 'z-bowl' then
    perform set_config('zerona.missing_pick_entry', p_entry_id::text, true);
    perform set_config('zerona.missing_pick_key', p_matchup_key, true);
    update public.zbowl_entries set picks = picks || jsonb_build_object(p_matchup_key,p_pick_id) where id = p_entry_id;
    perform set_config('zerona.missing_pick_entry', '', true);
    perform set_config('zerona.missing_pick_key', '', true);
  else
    update public.brackets set picks = picks || jsonb_build_object(p_matchup_key,p_pick_id),
      updated_at = clock_timestamp() where id = p_entry_id;
  end if;
  insert into public.commissioner_pick_edits (pool,bracket_id,matchup_key,actual_game_id,pick_id,actor_user_id,game_starts_at)
    values(p_pool,p_entry_id,p_matchup_key,p_game_id,p_pick_id,p_actor_id,v_start);
end;
$$;

revoke all on function public.fill_commissioner_missing_pick(text,uuid,text,text,text,timestamptz,jsonb,uuid)
from public, anon, authenticated;
grant execute on function public.fill_commissioner_missing_pick(text,uuid,text,text,text,timestamptz,jsonb,uuid)
to service_role;

notify pgrst, 'reload schema';
