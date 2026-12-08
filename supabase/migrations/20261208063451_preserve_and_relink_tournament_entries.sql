-- The roster is a projection of brackets, not a second owner of the login.
alter table public.tournament_entries
  alter column owner_user_id drop not null,
  drop constraint tournament_entries_owner_user_id_fkey;

alter table public.brackets
  alter column user_id drop not null,
  drop constraint brackets_user_id_fkey,
  add constraint brackets_user_id_fkey foreign key (user_id)
    references auth.users(id) on delete set null;

create or replace function private.prepare_bracket_entry()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.user_id is distinct from old.user_id then
    if (to_jsonb(new) - 'user_id') is distinct from (to_jsonb(old) - 'user_id') then
      raise exception 'Relinking a bracket cannot change its saved entry';
    end if;

    if new.user_id is null and pg_trigger_depth() > 1 then
      -- The foreign key has already removed the account. Preserve the entry.
      new.is_primary := false;
      return new;
    end if;

    if current_user in ('service_role', 'postgres') and old.user_id is null and new.user_id is not null then
      new.is_primary := not exists (
        select 1 from public.brackets b
        where b.user_id = new.user_id and b.season_year = new.season_year and b.is_primary
      );
      return new;
    end if;

    raise exception 'Bracket ownership cannot be changed';
  end if;

  new.display_name := coalesce(
    nullif(btrim(new.display_name), ''),
    (select p.username from public.profiles p where p.user_id = new.user_id)
  );

  if tg_op = 'INSERT' then
    new.is_primary := not exists (
      select 1 from public.brackets b
      where b.user_id = new.user_id and b.season_year = new.season_year and b.is_primary
    );
  elsif new.season_year is distinct from old.season_year
    or new.is_primary is distinct from old.is_primary then
    raise exception 'Bracket season and primary status cannot be changed';
  end if;

  return new;
end;
$$;

-- Pick edits still run through the original lock and bracket validation.
-- An owner-only update from the FK or commissioner never changes the picks.
drop trigger zbowl_validate_entry on public.zbowl_entries;

create trigger zbowl_validate_entry
before insert or update of id, season_key, display_name, picks, tiebreaker_total, created_at, updated_at
on public.zbowl_entries
for each row execute function public.zbowl_validate_entry();

-- The Z-Bowl column grants already exclude user_id from player inserts/updates.
-- Preserve that boundary explicitly for both sports through their existing RLS.
