-- Show the profile handle on the locked pick sheet without returning owner IDs or emails.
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
            'username', owner_profile.username,
            'is_mine', coalesce(b.user_id = s.viewer_id, false),
            'is_paid', coalesce(payment.is_paid, false),
            'picks', case when s.locked then b.picks else null end,
            'tiebreaker_total', case when s.locked then b.tiebreaker_total else null end
          ) order by b.created_at, b.id
        )
        from public.zbowl_entries b
        left join public.profiles owner_profile on s.locked and owner_profile.user_id = b.user_id
        left join public.zbowl_entry_payments payment on payment.bracket_id = b.id
        where b.season_key = s.season_key
      ), '[]'::jsonb)
    )
    from eligible_season s
  ), '{"locked":false,"entries":[]}'::jsonb);
$$;
