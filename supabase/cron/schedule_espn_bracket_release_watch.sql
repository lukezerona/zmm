-- Check for the full ESPN Round of 64 even when the official NCAA date is
-- missing or stale. Uses the existing season discovery function and Vault keys.
select cron.schedule(
  'watch-zmm-espn-bracket-release',
  '6,36 * * 3,4 *',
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
      body := '{"mode":"espn"}'::jsonb,
      timeout_milliseconds := 45000
    );
  $command$
);
