-- Refresh future Bowl matchups as well as today's scores. The live poller is
-- unchanged. Archived, practice and unpublished seasons cannot enter this job.
select cron.schedule('sync-zbowl-published-schedule', '2,17,32,47 * * * *', $job$
  select net.http_post(
    url := rtrim((select decrypted_secret from vault.decrypted_secrets where name = 'espn_sync_project_url'), '/')
      || '/functions/v1/sync-zbowl-games',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'apikey', (select decrypted_secret from vault.decrypted_secrets where name = 'espn_sync_secret_key')),
    body := jsonb_build_object('mode','schedule'),
    timeout_milliseconds := 95000
  )
  where exists (
    select 1 from public.zbowl_seasons s join public.zbowl_games g using (season_key)
    where s.published and not s.is_practice and g.is_championship and g.status not in ('final','canceled')
      and s.entries_lock_at <= now() + interval '30 days'
      and g.kickoff_at >= now() - interval '1 day'
  );
$job$);
