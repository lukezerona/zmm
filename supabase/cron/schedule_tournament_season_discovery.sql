-- Deploy discover-tournament-season before running this in the intended project.
-- Uses the same project URL and secret key already stored for ESPN sync.
-- Daily at 13:40 UTC, from October through March; discovery targets the upcoming
-- tournament and stops changing its dates once Selection Sunday has arrived.
select cron.schedule(
  'discover-zmm-tournament-season-daily',
  '40 13 * 1-3,10-12 *',
  $command$
    select net.http_post(
      url := rtrim((
        select decrypted_secret from vault.decrypted_secrets
        where name = 'espn_sync_project_url'
      ), '/') || '/functions/v1/discover-tournament-season',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'apikey', (
          select decrypted_secret from vault.decrypted_secrets
          where name = 'espn_sync_secret_key'
        )
      ),
      body := '{"mode":"sync"}'::jsonb,
      timeout_milliseconds := 45000
    );
  $command$
);
