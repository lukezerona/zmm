-- Prerequisites: the deployed sync-espn-games Edge Function and the two
-- existing ESPN sync Vault secrets. Season discovery sets tournament_start to
-- the configured season's Selection Sunday; this job needs no annual edit.
select cron.schedule(
  'sync-espn-selection-week',
  '*/2 * * 3,4 *',
  $command$
    with selection_window as (
      select
        config.season_year,
        config.tournament_start as first_date,
        least(config.tournament_start + 6, config.tournament_end) as last_date
      from public.espn_sync_config as config
      where config.source = 'mens-college-basketball'
        and config.enabled
        and config.lifecycle_override is null
        and (now() at time zone 'America/New_York')::date
          between config.tournament_start
            and least(config.tournament_start + 6, config.tournament_end)
    ),
    pending_sync as (
      select
        -- ESPN accepts individual dates. Rotate through the entire window
        -- every 14 minutes or less, without parallel calls to the same function.
        dates.first_date + (
          floor(extract(epoch from now()) / 120)::bigint
          % (dates.last_date - dates.first_date + 1)
        )::integer as fetch_date
      from selection_window as dates
      where not exists (
        -- Before tipoff, keep checking even if the field is complete so that
        -- changes to the schedule are picked up. After tipoff, finish any
        -- incomplete imports before handing off to the live scoreboard job.
        select 1
        from public.espn_games as games
        where games.season_year = dates.season_year
          and games.round_code = 'ROUND_OF_64'
        having count(*) >= 32 and min(games.starts_at) <= now()
      )
    )
    select net.http_post(
      url := rtrim((
        select decrypted_secret from vault.decrypted_secrets
        where name = 'espn_sync_project_url'
      ), '/') || '/functions/v1/sync-espn-games',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'apikey', (
          select decrypted_secret from vault.decrypted_secrets
          where name = 'espn_sync_secret_key'
        )
      ),
      body := jsonb_build_object(
        'mode', 'date',
        'date', to_char(pending_sync.fetch_date, 'YYYYMMDD')
      ),
      timeout_milliseconds := 45000
    )
    from pending_sync;
  $command$
);
