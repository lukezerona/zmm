-- Production Edge egress is rejected by ESPN; project database egress works.
-- Keep the HTTP extension out of exposed schemas and give only service_role
-- access to this fixed-destination RPC. Never accept a client-supplied URL.
create schema if not exists zmm_espn_net;
revoke all on schema zmm_espn_net from public, anon, authenticated;
grant usage on schema zmm_espn_net to service_role;

create extension if not exists http with schema zmm_espn_net;

create or replace function public.fetch_espn_scoreboard(p_date_scope text)
returns jsonb
language plpgsql
security invoker
set search_path = zmm_espn_net
as $$
declare
  result record;
begin
  if p_date_scope is null or p_date_scope !~ '^[0-9]{8}(-[0-9]{8})?$' then
    raise exception 'ESPN scoreboard date scope must be YYYYMMDD or YYYYMMDD-YYYYMMDD.'
      using errcode = '22023';
  end if;

  select response.status, response.content into result
  from zmm_espn_net.http_get(
    'https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/scoreboard?groups=50&limit=200&dates='
    || p_date_scope
  ) as response;

  if result.status is distinct from 200 then
    raise exception 'ESPN scoreboard returned HTTP % for %.', result.status, p_date_scope;
  end if;
  return result.content::jsonb;
end;
$$;

revoke all on function public.fetch_espn_scoreboard(text) from public, anon, authenticated;
grant execute on function public.fetch_espn_scoreboard(text) to service_role;
