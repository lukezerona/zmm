-- A saved bracket does not need an owner for a commissioner to fill a blank.
-- Commissioners can fill a blank before or after the player deadline once
-- bracket creation is open. Game-level kickoff and blank-only checks still apply.
create or replace function public.fill_commissioner_missing_pick(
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
  v_bowl_season public.zbowl_seasons%rowtype;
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
    if not found or v_entry.picks ? p_matchup_key
      or v_entry.picks is distinct from p_expected_picks then
      raise exception 'This bracket changed or the pick is not blank.' using errcode = '23514';
    end if;
    select * into v_bowl_season from public.zbowl_seasons where season_key = v_entry.season_key and published for share;
    if not found or exists (
      select 1 from public.zbowl_games where season_key = v_entry.season_key and is_championship and status = 'final'
    ) then
      raise exception 'This bracket is not eligible for a commissioner pick.' using errcode = '23514';
    end if;
    if v_bowl_season.entries_lock_at > clock_timestamp() and not v_bowl_season.is_practice and not exists (
      select 1 from public.zbowl_launches where season_year = v_bowl_season.season_year and approved_at is not null
    ) then
      raise exception 'Bracket creation has not opened.' using errcode = '23514';
    end if;
    select * into v_bowl from public.zbowl_games where season_key = v_entry.season_key and game_key = p_game_id for share;
    if not found or v_bowl.game_key <> p_matchup_key or v_bowl.status <> 'scheduled'
      or v_bowl.espn_schedule_issue is not null then
      raise exception 'This game is not eligible.' using errcode = '23514';
    end if;
    v_start := v_bowl.kickoff_at;
    -- Follow the entry's saved feeder picks, even when those games have not played.
    -- A canceled feeder is not a valid route to this game's slot.
    v_top := coalesce(nullif(v_bowl.top_team->>'id', ''), (
      select nullif(v_entry.picks->>feeder.game_key, '')
      from public.zbowl_games feeder
      where feeder.season_key = v_entry.season_key and feeder.game_key = v_bowl.top_from and feeder.status <> 'canceled'
    ));
    v_bottom := coalesce(nullif(v_bowl.bottom_team->>'id', ''), (
      select nullif(v_entry.picks->>feeder.game_key, '')
      from public.zbowl_games feeder
      where feeder.season_key = v_entry.season_key and feeder.game_key = v_bowl.bottom_from and feeder.status <> 'canceled'
    ));
    if v_top is null or v_bottom is null or v_top = v_bottom or p_pick_id not in (v_top, v_bottom) then
      raise exception 'That team cannot be picked in this matchup.' using errcode = '23514';
    end if;
  elsif p_pool = 'zmm' then
    select * into v_bracket from public.brackets where id = p_entry_id for update;
    if not found or v_bracket.picks ? p_matchup_key
      or v_bracket.picks is distinct from p_expected_picks then
      raise exception 'This bracket changed or the pick is not blank.' using errcode = '23514';
    end if;
    select * into v_config from public.espn_sync_config where source = 'mens-college-basketball' for share;
    if not found or v_config.season_year <> v_bracket.season_year or v_config.lifecycle_override in ('setup','final')
      or exists (select 1 from public.espn_games where season_year = v_bracket.season_year and round_code = 'CHAMPIONSHIP' and completed) then
      raise exception 'This bracket is not eligible for a commissioner pick.' using errcode = '23514';
    end if;
    select min(starts_at) into v_cutoff from public.espn_games where season_year = v_bracket.season_year and round_code = 'ROUND_OF_64'
      having count(*) >= 32;
    if v_config.lifecycle_override = 'picks_open' then v_cutoff := v_config.entry_deadline_override; end if;
    if v_cutoff is null or (v_cutoff > clock_timestamp() and v_config.lifecycle_override is distinct from 'picks_open'
      and not exists (
        select 1 from public.tournament_launches where season_year = v_bracket.season_year and approved_at is not null
      )) then
      raise exception 'Bracket creation has not opened.' using errcode = '23514';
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

create or replace function public.fill_commissioner_tiebreaker(
  p_pool text, p_entry_id uuid, p_total integer, p_game_id text,
  p_expected_start timestamptz, p_actor_id uuid
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_entry public.zbowl_entries%rowtype;
  v_season public.zbowl_seasons%rowtype;
  v_bracket public.brackets%rowtype;
  v_config public.espn_sync_config%rowtype;
  v_start timestamptz;
  v_cutoff timestamptz;
begin
  if p_actor_id is null or current_user <> 'service_role' then
    raise exception 'Commissioner server access required.' using errcode = '42501';
  end if;
  if p_entry_id is null or p_total is null or p_total < 0 or p_expected_start is null
    or coalesce(length(p_game_id), 0) not between 1 and 120 then
    raise exception 'Invalid championship tiebreaker.' using errcode = '23514';
  end if;

  if p_pool = 'z-bowl' then
    select * into v_entry from public.zbowl_entries where id = p_entry_id for update;
    if not found or v_entry.tiebreaker_total is not null then
      raise exception 'This bracket has no blank tiebreaker to fill.' using errcode = '23514';
    end if;
    select * into v_season from public.zbowl_seasons where season_key = v_entry.season_key and published for share;
    if not found or (v_season.entries_lock_at > clock_timestamp() and not v_season.is_practice and not exists (
      select 1 from public.zbowl_launches where season_year = v_season.season_year and approved_at is not null
    )) then
      raise exception 'Bracket creation has not opened.' using errcode = '23514';
    end if;
    select kickoff_at into v_start from public.zbowl_games
      where season_key = v_entry.season_key and game_key = p_game_id
        and is_championship and status = 'scheduled' and espn_schedule_issue is null
      for share;
  elsif p_pool = 'zmm' then
    select * into v_bracket from public.brackets where id = p_entry_id for update;
    if not found or v_bracket.tiebreaker_total is not null then
      raise exception 'This bracket has no blank tiebreaker to fill.' using errcode = '23514';
    end if;
    select * into v_config from public.espn_sync_config
      where source = 'mens-college-basketball' for share;
    if not found or v_config.season_year <> v_bracket.season_year or v_config.lifecycle_override in ('setup','final') then
      raise exception 'This season is not eligible.' using errcode = '23514';
    end if;
    select min(starts_at) into v_cutoff from public.espn_games
      where season_year = v_bracket.season_year and round_code = 'ROUND_OF_64' having count(*) >= 32;
    if v_config.lifecycle_override = 'picks_open' then v_cutoff := v_config.entry_deadline_override; end if;
    if v_cutoff is null or (v_cutoff > clock_timestamp() and v_config.lifecycle_override is distinct from 'picks_open'
      and not exists (
        select 1 from public.tournament_launches where season_year = v_bracket.season_year and approved_at is not null
      )) then
      raise exception 'Bracket creation has not opened.' using errcode = '23514';
    end if;
    select starts_at into v_start from public.espn_games
      where espn_event_id = p_game_id and season_year = v_bracket.season_year
        and round_code = 'CHAMPIONSHIP' and status_state = 'pre' and not completed
        and concat_ws(' ', status_description, status_detail) !~* 'cancel|postpon|\m(TBD|TBA)\M'
      for share;
  else
    raise exception 'Unknown pool.' using errcode = '23514';
  end if;

  if v_start is null or v_start is distinct from p_expected_start or v_start <= clock_timestamp() then
    raise exception 'The championship has started or its schedule changed.' using errcode = '23514';
  end if;

  if p_pool = 'z-bowl' then
    perform set_config('zerona.missing_pick_entry', p_entry_id::text, true);
    perform set_config('zerona.missing_pick_key', 'tiebreaker', true);
    update public.zbowl_entries set tiebreaker_total = p_total where id = p_entry_id;
    perform set_config('zerona.missing_pick_entry', '', true);
    perform set_config('zerona.missing_pick_key', '', true);
  else
    update public.brackets set tiebreaker_total = p_total, updated_at = clock_timestamp() where id = p_entry_id;
  end if;

  insert into public.commissioner_pick_edits (pool,bracket_id,matchup_key,actual_game_id,pick_id,actor_user_id,game_starts_at)
    values(p_pool,p_entry_id,'tiebreaker',p_game_id,p_total::text,p_actor_id,v_start);
end;
$$;

revoke all on function public.fill_commissioner_tiebreaker(text,uuid,integer,text,timestamptz,uuid)
  from public, anon, authenticated;
grant execute on function public.fill_commissioner_tiebreaker(text,uuid,integer,text,timestamptz,uuid)
  to service_role;

notify pgrst, 'reload schema';
