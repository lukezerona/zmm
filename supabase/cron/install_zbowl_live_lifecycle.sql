-- The same seasonal switch as ZMM, using the published bowl schedule instead
-- of hardcoded calendar dates. Bowl games may run past midnight Eastern.
create or replace function public.get_zbowl_espn_season(p_now timestamptz default now())
returns text
language sql
stable
security invoker
set search_path = ''
as $$
  select s.season_key
  from public.zbowl_seasons s
  join lateral (
    select max(g.kickoff_at) as last_kickoff
    from public.zbowl_games g
    where g.season_key = s.season_key and g.espn_event_id is not null
  ) schedule on schedule.last_kickoff is not null
  where s.published and not s.is_practice
    and p_now >= date_trunc('day', s.entries_lock_at, 'America/New_York')
    and p_now < greatest(
      (((schedule.last_kickoff at time zone 'America/New_York')::date + 1)::timestamp at time zone 'America/New_York'),
      schedule.last_kickoff + interval '12 hours'
    )
    and exists (
      select 1 from public.zbowl_games g where g.season_key = s.season_key and g.is_championship
        and g.status not in ('final', 'canceled')
    )
  order by s.season_year desc, s.entries_lock_at desc, s.season_key
  limit 1;
$$;

revoke all on function public.get_zbowl_espn_season(timestamptz) from public, anon, authenticated;
grant execute on function public.get_zbowl_espn_season(timestamptz) to service_role;

-- Cron runs this as the job owner. It needs no elevated privileges or browser grants.
create or replace function public.manage_zbowl_espn_sync(p_now timestamptz default now())
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_should_run boolean := public.get_zbowl_espn_season(p_now) is not null;
  v_job_id bigint;
begin
  select jobid into v_job_id from cron.job
  where jobname = 'sync-zbowl-espn-every-15-seconds' and active is distinct from v_should_run;
  if v_job_id is not null then
    perform cron.alter_job(job_id := v_job_id, active := v_should_run);
  end if;
  return v_should_run;
end;
$$;

revoke all on function public.manage_zbowl_espn_sync(timestamptz) from public, anon, authenticated, service_role;

-- The published-season RLS policies apply to these events too. Never add the
-- entry/picks table: the standings RPC controls pre-lock disclosure.
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'zbowl_games') then
    alter publication supabase_realtime add table public.zbowl_games;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'zbowl_seasons') then
    alter publication supabase_realtime add table public.zbowl_seasons;
  end if;
end;
$$;
