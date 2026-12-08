-- The commissioner server uses a service credential and compares the previous
-- owner before updating user_id. Only privileged roles may transfer entries.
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
      -- A deleted Auth account was detached by the foreign key.
      new.is_primary := false;
      return new;
    end if;

    if current_user in ('service_role', 'postgres') then
      new.is_primary := new.user_id is not null and not exists (
        select 1 from public.brackets b
        where b.user_id = new.user_id and b.season_year = new.season_year and b.is_primary
      );
      return new;
    end if;

    raise exception 'Bracket ownership cannot be changed';
  end if;

  if tg_op = 'UPDATE'
    and current_user in ('service_role', 'postgres')
    and pg_trigger_depth() > 1
    and not old.is_primary and new.is_primary
    and (to_jsonb(new) - 'is_primary') is not distinct from (to_jsonb(old) - 'is_primary') then
    -- The transfer trigger below promotes the old owner's oldest remaining
    -- bracket without editing its name, picks, timestamps, or payments.
    return new;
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

create or replace function private.promote_zmm_primary_after_transfer()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.user_id is null and pg_trigger_depth() > 1 then
    -- Account deletion detaches all of its entries. None need promotion.
    return new;
  end if;

  update public.brackets as replacement
  set is_primary = true
  where replacement.id = (
    select candidate.id from public.brackets as candidate
    where candidate.user_id = old.user_id and candidate.season_year = old.season_year
    order by candidate.created_at, candidate.id
    limit 1
  )
  and not exists (
    select 1 from public.brackets as primary_bracket
    where primary_bracket.user_id = old.user_id
      and primary_bracket.season_year = old.season_year and primary_bracket.is_primary
  );
  return new;
end;
$$;

revoke all on function private.promote_zmm_primary_after_transfer() from public, anon, authenticated;

drop trigger if exists promote_zmm_primary_after_transfer on public.brackets;
create trigger promote_zmm_primary_after_transfer
after update of user_id on public.brackets
for each row
when (old.is_primary and old.user_id is not null
  and old.user_id is distinct from new.user_id)
execute function private.promote_zmm_primary_after_transfer();

drop trigger if exists promote_zmm_primary_after_delete on public.brackets;
create trigger promote_zmm_primary_after_delete
after delete on public.brackets
for each row
when (old.is_primary and old.user_id is not null)
execute function private.promote_zmm_primary_after_transfer();
