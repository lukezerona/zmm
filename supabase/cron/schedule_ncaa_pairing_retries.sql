-- Run after the existing NCAA pairing jobs are installed. Keep their hourly
-- cadence and early-start window. If the NCAA bracket is still unpublished at
-- the usual cutoff, keep checking until it appears or the season ends.
do $patch$
declare
  target_name text;
  target_id bigint;
  target_command text;
  original_end constant text := 'config.tournament_start + 3';
  retry_end constant text := $window$(case when exists (
    select 1 from public.tournament_region_pairings as pairing
    where pairing.season_year = config.season_year
      and pairing.pairing_source = 'ncaa_official_bracket'
  ) then least(config.tournament_start + 3, config.tournament_end)
  else config.tournament_end end)$window$;
begin
  foreach target_name in array array[
    'sync-ncaa-region-pairings-hourly',
    'manage-espn-sync-season'
  ] loop
    select jobid, command into target_id, target_command
    from cron.job
    where jobname = target_name;

    if target_id is null then
      raise exception 'Missing NCAA sync job: %', target_name;
    end if;
    if position(retry_end in target_command) > 0 then
      continue;
    end if;
    if position(original_end in target_command) = 0 then
      raise exception 'Unexpected NCAA pairing window in Cron job %', target_name;
    end if;

    perform cron.alter_job(
      job_id := target_id,
      command := replace(target_command, original_end, retry_end)
    );
  end loop;
end
$patch$;
