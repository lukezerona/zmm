-- Install after the publication migration and Edge deployment. Only the early
-- postseason discovery window runs HTTP; an already-published year is skipped.
do $$
begin
  if (select count(*) from vault.secrets where name in ('espn_sync_project_url', 'espn_sync_secret_key')) <> 2 then
    raise exception 'Missing ESPN sync credentials in Vault';
  end if;
end;
$$;

select cron.schedule('discover-zbowl-season-hourly', '15 * * * *', $$
  with today as (select (now() at time zone 'America/New_York')::date as day)
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'espn_sync_project_url')
      || '/functions/v1/sync-zbowl-games',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'apikey', (select decrypted_secret from vault.decrypted_secrets where name = 'espn_sync_secret_key')),
    body := '{"mode":"discover"}'::jsonb,
    timeout_milliseconds := 120000
  )
  from today
  where (extract(month from day) = 12 or (extract(month from day) = 11 and extract(day from day) >= 24))
    and not exists (select 1 from public.zbowl_seasons s
      where s.season_year = extract(year from day) and s.published and not s.is_practice);
$$);
