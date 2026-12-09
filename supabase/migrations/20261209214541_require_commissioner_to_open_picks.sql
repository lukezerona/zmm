-- Publishing the field only enables a read-only preview. A commissioner
-- approval recorded in the existing per-sport launch table opens entries.
create function private.is_pool_launch_approved(p_bowl boolean, p_season_year smallint)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select auth.uid()) is not null
    and case when p_bowl then exists (
      select 1 from public.zbowl_launches l
      where l.season_year = p_season_year and l.approved_at is not null
    ) else exists (
      select 1 from public.tournament_launches l
      where l.season_year = p_season_year and l.approved_at is not null
    ) end;
$$;

revoke all on function private.is_pool_launch_approved(boolean, smallint) from public, anon, authenticated;
grant execute on function private.is_pool_launch_approved(boolean, smallint) to authenticated;

CREATE OR REPLACE FUNCTION private.bracket_access_state(p_season_year smallint)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with configured as (
    select
      config.season_year,
      config.lifecycle_override,
      config.entry_deadline_override
    from public.espn_sync_config as config
    where config.source = 'mens-college-basketball'
      and (select auth.uid()) is not null
    limit 1
  ),
  season_state as (
    select
      32 <= (
        select count(*)
        from public.espn_games as games
        where games.season_year = p_season_year
          and games.round_code = 'ROUND_OF_64'
      ) as has_field,
      exists (
        select 1
        from public.espn_games as games
        where games.season_year = p_season_year
          and games.round_code = 'ROUND_OF_64'
          and games.starts_at <= now()
      ) as has_started,
      exists (
        select 1
        from public.espn_games as games
        where games.season_year = p_season_year
          and games.round_code = 'CHAMPIONSHIP'
          and games.completed
      ) as championship_complete
  )
  select case
    when p_season_year < configured.season_year
      and season_state.championship_complete then 'revealed'
    when p_season_year <> configured.season_year then 'hidden'
    when configured.lifecycle_override = 'setup' then 'hidden'
    when configured.lifecycle_override = 'picks_open'
      and configured.entry_deadline_override > now() then 'open'
    when configured.lifecycle_override is not null then 'revealed'
    when not season_state.has_field then 'hidden'
    when season_state.has_started then 'revealed'
    when not private.is_pool_launch_approved(false, p_season_year) then 'hidden'
    else 'open'
  end
  from configured
  cross join season_state;
$function$;

CREATE OR REPLACE FUNCTION public.get_tournament_lifecycle()
 RETURNS TABLE(season_year smallint, configured_season_year smallint, phase text, field_ready boolean, entry_deadline timestamp with time zone, championship_tipoff timestamp with time zone, championship_complete boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with season_fields as (
    select
      games.season_year,
      count(*) filter (
        where games.round_code = 'ROUND_OF_64'
      ) >= 32 as field_ready,
      min(games.starts_at) filter (
        where games.round_code = 'ROUND_OF_64'
      ) as entry_deadline,
      max(games.starts_at) filter (
        where games.round_code = 'CHAMPIONSHIP'
      ) as championship_tipoff,
      coalesce(
        bool_or(games.completed) filter (
          where games.round_code = 'CHAMPIONSHIP'
        ),
        false
      ) as championship_complete
    from public.espn_games as games
    group by games.season_year
  ),
  latest_ready_field as (
    select fields.*
    from season_fields as fields
    where fields.field_ready
    order by fields.season_year desc
    limit 1
  ),
  configured_season as (
    select
      config.season_year,
      config.lifecycle_override,
      config.entry_deadline_override
    from public.espn_sync_config as config
    where config.source = 'mens-college-basketball'
    limit 1
  ),
  selected_season as (
    select
      coalesce(
        ready.season_year,
        configured.season_year
      )::smallint as season_year,
      configured.season_year::smallint as configured_season_year,
      coalesce(ready.field_ready, false) as field_ready,
      ready.entry_deadline,
      ready.championship_tipoff,
      coalesce(ready.championship_complete, false) as championship_complete,
      configured.lifecycle_override,
      configured.entry_deadline_override
    from configured_season as configured
    left join latest_ready_field as ready on true
  )
  select
    selected.season_year,
    selected.configured_season_year,
    case
      when selected.lifecycle_override = 'setup' then 'setup'
      when selected.lifecycle_override = 'picks_open'
        and selected.entry_deadline_override > now() then 'picks_open'
      when selected.lifecycle_override = 'picks_open' then 'live'
      when selected.lifecycle_override is not null then selected.lifecycle_override
      when not selected.field_ready then 'setup'
      when selected.championship_complete then 'final'
      when selected.entry_deadline <= now() then 'live'
      when private.bracket_access_state(selected.season_year) is distinct from 'open' then 'setup'
      else 'picks_open'
    end as phase,
    case
      when selected.lifecycle_override = 'setup' then false
      else selected.field_ready
    end as field_ready,
    case
      when selected.lifecycle_override is not null
        then selected.entry_deadline_override
      else selected.entry_deadline
    end as entry_deadline,
    selected.championship_tipoff,
    case
      when selected.lifecycle_override in ('setup', 'picks_open', 'live')
        then false
      when selected.lifecycle_override = 'final' then true
      else selected.championship_complete
    end as championship_complete
  from selected_season as selected
  where (select auth.uid()) is not null;
$function$;

-- Return only approval status, not the launch record or recipient details.
-- PostgREST exposes this computed field when selecting a bowl season.
create function public.picks_approved(candidate public.zbowl_seasons)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select (candidate).published and
    ((candidate).is_practice or private.is_pool_launch_approved(true, (candidate).season_year::smallint));
$$;

revoke all on function public.picks_approved(public.zbowl_seasons) from public, anon, authenticated;
grant execute on function public.picks_approved(public.zbowl_seasons) to authenticated;

alter policy zbowl_entries_insert_own_before_lock on public.zbowl_entries
with check (user_id = (select auth.uid()) and season_key in (
  select s.season_key from public.zbowl_seasons s
  where public.picks_approved(s) and s.entries_lock_at > (select statement_timestamp())
));

alter policy zbowl_entries_update_own_before_lock on public.zbowl_entries
using (user_id = (select auth.uid()) and season_key in (
  select s.season_key from public.zbowl_seasons s
  where public.picks_approved(s) and s.entries_lock_at > (select statement_timestamp())
))
with check (user_id = (select auth.uid()) and season_key in (
  select s.season_key from public.zbowl_seasons s
  where public.picks_approved(s) and s.entries_lock_at > (select statement_timestamp())
));

alter policy zbowl_entries_delete_own_extra_before_lock on public.zbowl_entries
using (user_id = (select auth.uid()) and season_key in (
  select s.season_key from public.zbowl_seasons s
  where public.picks_approved(s) and s.entries_lock_at > (select statement_timestamp())
));

notify pgrst, 'reload schema';
