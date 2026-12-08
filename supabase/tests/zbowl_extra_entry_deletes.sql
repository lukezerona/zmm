-- Run against a sandbox after the delete migration. All fixtures are rolled back.
begin;

do $$
declare
  owner_id uuid := gen_random_uuid();
  other_id uuid := gen_random_uuid();
  open_season text := 'delete-test-open-' || gen_random_uuid();
  locked_season text := 'delete-test-locked-' || gen_random_uuid();
  tied_id_a uuid := gen_random_uuid();
  tied_id_b uuid := gen_random_uuid();
  primary_id uuid := least(tied_id_a, tied_id_b);
  extra_id uuid := gen_random_uuid();
  other_extra_id uuid := gen_random_uuid();
  locked_extra_id uuid := gen_random_uuid();
  tied_extra_id uuid := greatest(tied_id_a, tied_id_b);
  deleted_id uuid;
  deleted_count integer;
begin
  insert into auth.users (id) values (owner_id), (other_id);
  insert into public.zbowl_seasons (season_key, season_year, label, published, entries_lock_at)
  values
    (open_season, 2099, 'Temporary open deletion test', true, clock_timestamp() + interval '1 hour'),
    (locked_season, 2099, 'Temporary locked deletion test', true, clock_timestamp() + interval '1 hour');

  insert into public.zbowl_entries (id, season_key, user_id, display_name, created_at)
  values
    (primary_id, open_season, owner_id, 'Primary', statement_timestamp() - interval '1 minute'),
    (tied_extra_id, open_season, owner_id, 'Tied entry', statement_timestamp() - interval '1 minute'),
    (extra_id, open_season, owner_id, 'Extra', statement_timestamp()),
    (gen_random_uuid(), open_season, other_id, 'Other primary', statement_timestamp() - interval '1 minute'),
    (other_extra_id, open_season, other_id, 'Other extra', statement_timestamp()),
    (gen_random_uuid(), locked_season, owner_id, 'Locked primary', statement_timestamp() - interval '1 minute'),
    (locked_extra_id, locked_season, owner_id, 'Locked extra', statement_timestamp());

  update public.zbowl_seasons set entries_lock_at = statement_timestamp() - interval '1 minute'
  where season_key = locked_season;

  if has_table_privilege('anon', 'public.zbowl_entries', 'DELETE') then
    raise exception 'Anonymous role must not be granted DELETE';
  end if;

  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  execute 'set local role authenticated';

  -- Owner can remove all extras in one operation, but never the primary or other accounts' rows.
  delete from public.zbowl_entries where season_key = open_season;
  get diagnostics deleted_count = row_count;
  if deleted_count <> 2
    or not exists (select 1 from public.zbowl_entries where id = primary_id)
    or exists (select 1 from public.zbowl_entries where id in (extra_id, tied_extra_id)) then
    raise exception 'Delete did not protect the primary or remove only the expected extras';
  end if;

  delete from public.zbowl_entries where id = primary_id returning id into deleted_id;
  if found then raise exception 'Owner was able to delete their last entry'; end if;

  delete from public.zbowl_entries where id = other_extra_id returning id into deleted_id;
  if found then raise exception 'Player was able to delete another user''s entry'; end if;

  delete from public.zbowl_entries where id = locked_extra_id returning id into deleted_id;
  if found then raise exception 'Player was able to delete after lock'; end if;

  execute 'reset role';
  if not exists (select 1 from public.zbowl_entries where id = other_extra_id) then
    raise exception 'Another household''s bracket did not survive the bulk delete';
  end if;

  -- Simulate a statement that started before the lock but reaches the trigger afterward.
  update public.zbowl_seasons set entries_lock_at = statement_timestamp() + interval '1 microsecond'
  where season_key = locked_season;
  execute 'set local role authenticated';
  begin
    delete from public.zbowl_entries where id = locked_extra_id;
    raise exception 'Delete crossing the cutoff did not fail';
  exception
    when check_violation then
      if sqlerrm <> 'Z-Bowl picks are locked.' then raise; end if;
  end;

  execute 'reset role';
end;
$$;

rollback;
