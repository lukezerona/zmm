-- Run after the tournament launch migrations and Edge Function deployment.
-- Every Monday at 15:00 UTC (10 AM EST / 11 AM EDT).
select cron.schedule(
  'check-zmm-email-health-weekly',
  '0 15 * * 1',
  $command$
    select net.http_post(
      url := (
        select decrypted_secret
        from vault.decrypted_secrets
        where name = 'espn_sync_project_url'
      ) || '/functions/v1/manage-tournament-launch',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'apikey', (
          select decrypted_secret
          from vault.decrypted_secrets
          where name = 'espn_sync_secret_key'
        )
      ),
      body := '{"mode":"email-health"}'::jsonb,
      timeout_milliseconds := 30000
    )
  $command$
);
