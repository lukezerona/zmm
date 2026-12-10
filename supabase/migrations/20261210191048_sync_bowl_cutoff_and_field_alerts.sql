-- Official Z-Bowl cutoffs follow the earliest eligible kickoff, just like ZMM.
-- Keep verified ESPN changes separate from the commissioner-approved pick map.
alter table public.zbowl_games add column espn_schedule_issue text;
alter table public.zbowl_launches add column last_field_change_signature text;
alter table public.tournament_launches add column last_field_change_signature text;

create function public.apply_zbowl_schedule_refresh(p_season_key text, p_changes jsonb)
returns timestamptz
language plpgsql
security invoker
set search_path = ''
as $$
declare
  next_cutoff timestamptz;
  current_cutoff timestamptz;
begin
  if jsonb_typeof(p_changes) is distinct from 'array' or jsonb_array_length(p_changes) > 150 then
    raise exception 'Expected at most 150 schedule changes';
  end if;
  select entries_lock_at into current_cutoff from public.zbowl_seasons
    where season_key = p_season_key and published and not is_practice for no key update;
  if not found then return null; end if;

  update public.zbowl_games as g
  set kickoff_at = coalesce(c.kickoff_at, g.kickoff_at),
    status = case when c.canceled then 'canceled'
      when g.status = 'canceled' and c.scheduled then 'scheduled'
      else g.status end,
    espn_schedule_issue = nullif(c.issue, '')
  from jsonb_to_recordset(p_changes) as c(event_id text, kickoff_at timestamptz, canceled boolean, scheduled boolean, issue text)
  where g.season_key = p_season_key and g.espn_event_id = c.event_id
    and g.status not in ('live','final')
    and (g.kickoff_at is distinct from coalesce(c.kickoff_at, g.kickoff_at)
      or (c.canceled and g.status <> 'canceled')
      or (c.scheduled and g.status = 'canceled')
      or g.espn_schedule_issue is distinct from nullif(c.issue, ''));

  select min(kickoff_at) into next_cutoff from public.zbowl_games
    where season_key = p_season_key and status <> 'canceled' and espn_event_id is not null;
  if next_cutoff is not null and next_cutoff is distinct from current_cutoff then
    update public.zbowl_seasons set entries_lock_at = next_cutoff where season_key = p_season_key;
  end if;
  return coalesce(next_cutoff, current_cutoff);
end;
$$;

revoke all on function public.apply_zbowl_schedule_refresh(text, jsonb) from public, anon, authenticated;
grant execute on function public.apply_zbowl_schedule_refresh(text, jsonb) to service_role;

notify pgrst, 'reload schema';
