-- Install after the migrations and Edge deployments. Leave the private
-- zbowl_emails_enabled setting false for Dev or preview-only operation.
do $$
begin
  if (select count(*) from vault.secrets where name in ('espn_sync_project_url', 'espn_sync_secret_key')) <> 2 then
    raise exception 'Missing existing ESPN sync credentials in Vault';
  end if;
end;
$$;

select cron.schedule('check-zbowl-tournament-launch', '11,26,41,56 * * * *', $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'espn_sync_project_url')
      || '/functions/v1/manage-tournament-launch',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'apikey', (select decrypted_secret from vault.decrypted_secrets where name = 'espn_sync_secret_key')),
    body := '{"mode":"check","pool":"z-bowl"}'::jsonb,
    timeout_milliseconds := 60000
  )
  where exists (select 1 from public.zbowl_seasons
    where published and not is_practice and entries_lock_at > now())
    and exists (select 1 from public.tournament_communications_config
      where source = 'mens-college-basketball' and zbowl_emails_enabled);
$$);

select cron.schedule('send-zbowl-bracket-reminders', '4,19,34,49 * * * *', $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'espn_sync_project_url')
      || '/functions/v1/send-bracket-reminders',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'apikey', (select decrypted_secret from vault.decrypted_secrets where name = 'espn_sync_secret_key')),
    body := '{"mode":"run","pool":"z-bowl"}'::jsonb,
    timeout_milliseconds := 60000
  )
  where exists (select 1 from public.zbowl_seasons
    where published and not is_practice and entries_lock_at > now()
    and entries_lock_at <= now() + interval '3 days')
    and exists (select 1 from public.tournament_communications_config
      where source = 'mens-college-basketball' and zbowl_emails_enabled);
$$);
