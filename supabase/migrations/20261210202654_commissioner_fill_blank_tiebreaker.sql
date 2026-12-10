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
  v_commissioner_tiebreaker boolean := false;
begin
  select s.entries_lock_at into v_lock_at
  from public.zbowl_seasons as s
  where s.season_key = new.season_key and s.published;

  if tg_op = 'UPDATE' and current_user = 'service_role' and v_late_key <> ''
    and current_setting('zerona.missing_pick_entry', true) = old.id::text then
    if v_late_key = 'tiebreaker' then
      v_commissioner_tiebreaker := old.tiebreaker_total is null and new.tiebreaker_total is not null
        and (to_jsonb(new) - 'tiebreaker_total') = (to_jsonb(old) - 'tiebreaker_total');
      v_commissioner_fill := v_commissioner_tiebreaker;
    else
      v_commissioner_fill := not (old.picks ? v_late_key) and new.picks ? v_late_key
        and (new.picks - v_late_key) = old.picks
        and (to_jsonb(new) - 'picks') = (to_jsonb(old) - 'picks');
    end if;
  end if;

  if v_lock_at is null or (clock_timestamp() >= v_lock_at and not v_commissioner_fill) then
    raise exception 'Z-Bowl picks are locked.' using errcode = '23514';
  end if;

  new.display_name := btrim(new.display_name);
  if jsonb_typeof(new.picks) is distinct from 'object' or octet_length(new.picks::text) > 32768 then
    raise exception 'Invalid picks.' using errcode = '23514';
  end if;

  if not v_commissioner_tiebreaker and exists (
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

-- The server authenticates the commissioner. Recheck that the tiebreaker is
-- blank and that championship kickoff has not changed or passed.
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
    if not found or v_entry.user_id is null or v_entry.tiebreaker_total is not null then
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
    if not found or v_bracket.user_id is null or v_bracket.tiebreaker_total is not null then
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
