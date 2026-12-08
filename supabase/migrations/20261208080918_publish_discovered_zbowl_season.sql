-- Only the scheduler's service role may publish an automatically verified season.
-- The season and all its games become visible in the same commit.
create or replace function public.publish_discovered_zbowl_season(p_year integer, p_games jsonb)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_key text := p_year::text || '-espn';
  v_deadline timestamptz;
begin
  if p_year is null or p_year not between 2000 and 2200 or jsonb_typeof(p_games) is distinct from 'array'
    or jsonb_array_length(p_games) not between 4 and 150 then
    raise exception 'Invalid discovered bowl season';
  end if;
  perform pg_advisory_xact_lock(232231, p_year);
  if exists (select 1 from public.zbowl_seasons s where s.season_year = p_year and s.published and not s.is_practice) then
    return 'already-published';
  end if;
  if exists (select 1 from public.zbowl_seasons s where s.season_key = v_key)
    or exists (select 1 from public.zbowl_entries e join public.zbowl_seasons s using (season_key)
      where s.season_year = p_year and not s.is_practice) then
    return 'needs-review';
  end if;

  if exists (select 1 from jsonb_populate_recordset(null::public.zbowl_games, p_games) g
      where g.season_key is distinct from v_key or g.espn_event_id is null
        or g.status is null or g.status not in ('scheduled', 'canceled')
        or g.kickoff_at is null or extract(year from g.kickoff_at at time zone 'America/New_York') not between p_year and p_year + 1)
    or (select count(*) from jsonb_populate_recordset(null::public.zbowl_games, p_games) g where g.is_championship) <> 1
    or not exists (select 1 from jsonb_populate_recordset(null::public.zbowl_games, p_games) g where g.round_number = 0 and g.status = 'scheduled') then
    raise exception 'The discovered schedule is incomplete or inconsistent';
  end if;

  select min(kickoff_at) into v_deadline from jsonb_populate_recordset(null::public.zbowl_games, p_games)
  where status = 'scheduled';
  if v_deadline is null or v_deadline <= clock_timestamp() then return 'too-late'; end if;

  insert into public.zbowl_seasons (season_key, season_year, label, is_practice, published, entries_lock_at)
  values (v_key, p_year, p_year::text || '–' || right((p_year + 1)::text, 2) || ' Bowl Season', false, true, v_deadline);

  insert into public.zbowl_games (
    season_key, game_key, espn_event_id, title, kickoff_at, broadcast, venue, round_number,
    sort_order, top_team, bottom_team, top_from, bottom_from, is_championship, status
  ) select season_key, game_key, espn_event_id, title, kickoff_at, broadcast, venue, round_number,
    sort_order, top_team, bottom_team, top_from, bottom_from, is_championship, status
  from jsonb_populate_recordset(null::public.zbowl_games, p_games);
  return 'published';
end;
$$;

revoke all on function public.publish_discovered_zbowl_season(integer, jsonb) from public, anon, authenticated;
grant execute on function public.publish_discovered_zbowl_season(integer, jsonb) to service_role;
