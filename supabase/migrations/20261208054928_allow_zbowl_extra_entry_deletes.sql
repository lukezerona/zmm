-- Players can only target their own brackets in a published, open season.
create policy zbowl_entries_delete_own_extra_before_lock
on public.zbowl_entries for delete to authenticated
using (
  user_id = (select auth.uid())
  and season_key in (
    select s.season_key
    from public.zbowl_seasons as s
    where s.published and s.entries_lock_at > (select statement_timestamp())
  )
);

grant delete on public.zbowl_entries to authenticated;

-- Check the primary with a separate SELECT, not a self-referencing RLS policy.
-- The editor orders by the same immutable (created_at, id) pair.
create function private.zbowl_protect_entry_delete()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user = 'authenticated' then
    if not exists (
      select 1
      from public.zbowl_entries as older
      where older.user_id = old.user_id
        and older.season_key = old.season_key
        and (older.created_at, older.id) < (old.created_at, old.id)
    ) then
      return null;
    end if;

    -- Use the actual clock after the row lock, as with pick saves.
    if not exists (
      select 1
      from public.zbowl_seasons as s
      where s.season_key = old.season_key
        and s.published
        and s.entries_lock_at > clock_timestamp()
    ) then
      raise exception 'Z-Bowl picks are locked.' using errcode = '23514';
    end if;
  end if;

  return old;
end;
$$;

revoke all on function private.zbowl_protect_entry_delete() from public, anon, authenticated;
create trigger zbowl_protect_entry_delete
before delete on public.zbowl_entries
for each row execute function private.zbowl_protect_entry_delete();
