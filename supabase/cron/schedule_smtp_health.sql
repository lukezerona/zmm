-- Run after provisioning the commissioner's +zmm-smtp-check Auth test user.
-- Set email_confirm and the admin app_metadata flag zmm_smtp_health_check on
-- that user. Leave it without a profile so it stays out of the tournament.
-- Put the project's publishable key in Vault as zmm_smtp_health_publishable_key.
-- Runs on the first of every month at 15:00 UTC (10 AM EST / 11 AM EDT).
select cron.schedule(
  'check-zmm-smtp-health-monthly',
  '0 15 1 * *',
  $command$
    with settings as (
      select
        (select decrypted_secret from vault.decrypted_secrets
          where name = 'espn_sync_project_url') as project_url,
        (select decrypted_secret from vault.decrypted_secrets
          where name = 'zmm_smtp_health_publishable_key') as api_key
    )
    select net.http_post(
      url := rtrim(settings.project_url, '/') || '/auth/v1/recover',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'apikey', settings.api_key
      ),
      body := jsonb_build_object('email', test_user.email),
      timeout_milliseconds := 30000
    )
    from public.tournament_communications_config as config
    join auth.users as test_user
      on test_user.email = replace(lower(config.commissioner_email), '@', '+zmm-smtp-check@')
    cross join settings
    where config.source = 'mens-college-basketball'
      and settings.project_url is not null
      and settings.api_key is not null
      and test_user.raw_app_meta_data @> '{"zmm_smtp_health_check":true}'::jsonb
      and test_user.email_confirmed_at is not null
      and test_user.last_sign_in_at is null
      and not exists (
        select 1 from public.profiles where user_id = test_user.id
      );
  $command$
);
