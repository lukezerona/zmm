-- Keep ordinary entry reads owner-only. This separate projection deliberately
-- shares only the standings fields, with pick and tiebreak visibility set by the database clock.
create schema zbowl_internal;
revoke all on schema zbowl_internal from public, anon, authenticated;
grant usage on schema zbowl_internal to authenticated;

create function zbowl_internal.standings(p_season_key text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with viewer as (
    select (select auth.uid()) as id
  ), eligible_season as (
    select s.season_key, viewer.id as viewer_id,
      s.entries_lock_at <= statement_timestamp() as locked
    from public.zbowl_seasons as s
    cross join viewer
    where s.season_key = p_season_key
      and s.published
      and viewer.id is not null
      and exists (select 1 from public.profiles p where p.user_id = viewer.id)
  )
  select coalesce((
    select jsonb_build_object(
      'locked', s.locked,
      'entries', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'id', b.id,
            'display_name', b.display_name,
            'is_mine', coalesce(b.user_id = s.viewer_id, false),
            'picks', case when s.locked then b.picks else null end,
            'tiebreaker_total', case when s.locked then b.tiebreaker_total else null end
          ) order by b.created_at, b.id
        )
        from public.zbowl_entries b
        where b.season_key = s.season_key
      ), '[]'::jsonb)
    )
    from eligible_season s
  ), '{"locked":false,"entries":[]}'::jsonb);
$$;

revoke all on function zbowl_internal.standings(text) from public, anon, authenticated;
grant execute on function zbowl_internal.standings(text) to authenticated;

create function public.get_zbowl_standings(p_season_key text)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select zbowl_internal.standings(p_season_key);
$$;

revoke all on function public.get_zbowl_standings(text) from public, anon, authenticated;
grant execute on function public.get_zbowl_standings(text) to authenticated;
