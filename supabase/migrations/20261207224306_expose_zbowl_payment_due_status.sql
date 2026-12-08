-- Keep payment records private. Add only their status to the existing signed-in standings projection.
create or replace function zbowl_internal.standings(p_season_key text)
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
            'is_paid', coalesce(payment.is_paid, false),
            'picks', case when s.locked then b.picks else null end,
            'tiebreaker_total', case when s.locked then b.tiebreaker_total else null end
          ) order by b.created_at, b.id
        )
        from public.zbowl_entries b
        left join public.zbowl_entry_payments payment on payment.bracket_id = b.id
        where b.season_key = s.season_key
      ), '[]'::jsonb)
    )
    from eligible_season s
  ), '{"locked":false,"entries":[]}'::jsonb);
$$;

revoke all on function zbowl_internal.standings(text) from public, anon, authenticated;
grant execute on function zbowl_internal.standings(text) to authenticated;
