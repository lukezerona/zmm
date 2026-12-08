-- ESPN can reject direct Edge Function egress. Use the database HTTP extension
-- behind a fixed-destination RPC, with no access for browser API roles.
create schema if not exists zmm_espn_net;
revoke all on schema zmm_espn_net from public, anon, authenticated;
grant usage on schema zmm_espn_net to service_role;
create extension if not exists http with schema zmm_espn_net;

create or replace function public.fetch_zbowl_espn_scoreboard(p_day text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_status integer;
  v_content text;
begin
  if p_day is null or p_day !~ '^[0-9]{8}$' then
    raise exception 'ESPN Bowl Games date must be YYYYMMDD' using errcode = '22023';
  end if;
  select status, content into v_status, v_content
  from zmm_espn_net.http_get(
    'https://site.api.espn.com/apis/site/v2/sports/football/college-football/scoreboard?groups=80&limit=200&dates=' || p_day
  );
  if v_status is distinct from 200 then
    raise exception 'ESPN returned HTTP % for %', v_status, p_day;
  end if;
  return v_content::jsonb;
end;
$$;

revoke all on function public.fetch_zbowl_espn_scoreboard(text) from public, anon, authenticated;
grant execute on function public.fetch_zbowl_espn_scoreboard(text) to service_role;
