-- Requires install_zbowl_live_lifecycle.sql, the separately deployed
-- sync-zbowl-games Edge Function, pg_net,
-- and the existing ESPN project URL + secret API key in Supabase Vault.
do $$
begin
  if (select count(*) from vault.secrets where name in ('espn_sync_project_url', 'espn_sync_secret_key')) <> 2 then
    raise exception 'Missing ZMM ESPN sync credentials in Vault';
  end if;
end;
$$;

select cron.unschedule(jobid) from cron.job where jobname = 'sync-zbowl-espn-every-30-seconds';

select cron.schedule('sync-zbowl-espn-every-15-seconds', '15 seconds', $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'espn_sync_project_url')
      || '/functions/v1/sync-zbowl-games',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'apikey', (select decrypted_secret from vault.decrypted_secrets where name = 'espn_sync_secret_key')),
    body := '{"mode":"auto"}'::jsonb,
    timeout_milliseconds := 14000
  )
  where public.get_zbowl_espn_season() is not null;
  -- The first tick after the championship or window end shuts this job down.
  select public.manage_zbowl_espn_sync() where public.get_zbowl_espn_season() is null;
$$);

select cron.schedule('manage-zbowl-espn-season', '5 * * * *', $$
  select public.manage_zbowl_espn_sync();
$$);

select public.manage_zbowl_espn_sync();

select cron.schedule('cleanup-zbowl-espn-cron-history', '25 5 * * *', $$
  delete from cron.job_run_details
  where end_time < now() - interval '2 days'
    and jobid in (select jobid from cron.job where jobname in
      ('sync-zbowl-espn-every-15-seconds', 'cleanup-zbowl-espn-cron-history', 'manage-zbowl-espn-season'));
$$);
