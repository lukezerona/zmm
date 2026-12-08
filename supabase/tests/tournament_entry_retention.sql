-- Run inside a transaction and roll it back. Never run with real user IDs.
insert into auth.users (id, email) values
  ('a1000000-0000-4000-8000-000000000001', 'retention-old@example.invalid'),
  ('a1000000-0000-4000-8000-000000000002', 'retention-new@example.invalid'),
  ('a1000000-0000-4000-8000-000000000003', 'retention-other@example.invalid');

insert into public.brackets (id, user_id, season_year, display_name, picks, tiebreaker_total)
values ('b1000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000001',
  2001, 'Retained basketball entry', '{"championship":"team:retention"}', 141);

insert into public.bracket_payments (bracket_id, is_paid, paid_at, note)
values ('b1000000-0000-4000-8000-000000000001', true, now(), 'Retained basketball payment');

insert into public.zbowl_seasons (season_key, season_year, label, is_practice, published, entries_lock_at)
values ('retention-fixture', 2001, 'Retention fixture', true, true, now() + interval '1 day');

insert into public.zbowl_entries (id, user_id, season_key, display_name, picks, tiebreaker_total)
values ('b1000000-0000-4000-8000-000000000002', 'a1000000-0000-4000-8000-000000000001',
  'retention-fixture', 'Retained football entry', '{}', 45);

insert into public.zbowl_entry_payments (bracket_id, is_paid, paid_at, note)
values ('b1000000-0000-4000-8000-000000000002', true, now(), 'Retained football payment');

update public.zbowl_seasons set entries_lock_at = now() - interval '1 day' where season_key = 'retention-fixture';
delete from auth.users where id = 'a1000000-0000-4000-8000-000000000001';

do $$
begin
  if not exists (
    select 1 from public.brackets b
    join public.tournament_entries r on r.bracket_id = b.id
    join public.bracket_payments p on p.bracket_id = b.id
    where b.id = 'b1000000-0000-4000-8000-000000000001'
      and b.user_id is null and r.owner_user_id is null and not b.is_primary
      and b.display_name = 'Retained basketball entry' and b.picks->>'championship' = 'team:retention'
      and b.tiebreaker_total = 141 and p.is_paid and p.note = 'Retained basketball payment'
  ) then raise exception 'ZMM history, roster or payment was lost'; end if;

  if not exists (
    select 1 from public.zbowl_entries b
    join public.zbowl_entry_payments p on p.bracket_id = b.id
    where b.id = 'b1000000-0000-4000-8000-000000000002'
      and b.user_id is null and b.display_name = 'Retained football entry'
      and b.tiebreaker_total = 45 and p.is_paid and p.note = 'Retained football payment'
  ) then raise exception 'Locked Z-Bowl history or payment was lost'; end if;
end;
$$;

-- A new account with the original email still does not own the old entries.
update auth.users set email = 'retention-old@example.invalid'
where id = 'a1000000-0000-4000-8000-000000000002';

set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1000000-0000-4000-8000-000000000002', true);
do $$
begin
  update public.brackets set user_id = auth.uid()
  where id = 'b1000000-0000-4000-8000-000000000001';
  if found then raise exception 'A player reclaimed a basketball entry'; end if;

  begin
    update public.zbowl_entries set user_id = auth.uid()
    where id = 'b1000000-0000-4000-8000-000000000002';
    raise exception 'A player can update football ownership';
  exception when insufficient_privilege then null;
  end;
end;
$$;
reset role;

set local role service_role;
update public.brackets set user_id = 'a1000000-0000-4000-8000-000000000002'
where id = 'b1000000-0000-4000-8000-000000000001' and user_id is null;

update public.zbowl_entries set user_id = 'a1000000-0000-4000-8000-000000000002'
where id = 'b1000000-0000-4000-8000-000000000002' and user_id is null;

do $$
begin
  if not exists (
    select 1 from public.brackets b join public.tournament_entries r on r.bracket_id = b.id
    where b.id = 'b1000000-0000-4000-8000-000000000001'
      and b.is_primary and b.user_id = 'a1000000-0000-4000-8000-000000000002' and r.owner_user_id = b.user_id
  ) then raise exception 'ZMM relink failed'; end if;

  if not exists (
    select 1 from public.zbowl_entries where id = 'b1000000-0000-4000-8000-000000000002'
      and user_id = 'a1000000-0000-4000-8000-000000000002' and tiebreaker_total = 45
  ) then raise exception 'Z-Bowl relink failed'; end if;

  begin
    update public.zbowl_entries set tiebreaker_total = 99
    where id = 'b1000000-0000-4000-8000-000000000002';
    raise exception 'Locked Z-Bowl picks became editable';
  exception when check_violation then null;
  end;
end;
$$;
reset role;

-- Reassign linked entries, including a locked bowl bracket. The old
-- owner's oldest remaining ZMM entry becomes primary.
insert into public.brackets (id, user_id, season_year, display_name, picks, tiebreaker_total)
values
  ('b1000000-0000-4000-8000-000000000003', 'a1000000-0000-4000-8000-000000000002',
    2001, 'Remaining basketball entry', '{}', 142),
  ('b1000000-0000-4000-8000-000000000004', 'a1000000-0000-4000-8000-000000000003',
    2001, 'Receiving account primary', '{}', 143);

set local role service_role;
update public.brackets set user_id = 'a1000000-0000-4000-8000-000000000003'
where id = 'b1000000-0000-4000-8000-000000000001'
  and user_id = 'a1000000-0000-4000-8000-000000000002';

update public.zbowl_entries set user_id = 'a1000000-0000-4000-8000-000000000003'
where id = 'b1000000-0000-4000-8000-000000000002'
  and user_id = 'a1000000-0000-4000-8000-000000000002';

do $$
begin
  if not exists (
    select 1 from public.brackets b
    join public.tournament_entries r on r.bracket_id = b.id
    join public.bracket_payments p on p.bracket_id = b.id
    where b.id = 'b1000000-0000-4000-8000-000000000001'
      and b.user_id = 'a1000000-0000-4000-8000-000000000003' and r.owner_user_id = b.user_id
      and not b.is_primary and b.display_name = 'Retained basketball entry'
      and b.picks->>'championship' = 'team:retention' and b.tiebreaker_total = 141 and p.is_paid
  ) or (select count(*) from public.brackets where id in (
    'b1000000-0000-4000-8000-000000000003', 'b1000000-0000-4000-8000-000000000004'
  ) and is_primary) <> 2 then
    raise exception 'ZMM transfer failed to preserve picks, payments, or primary entries';
  end if;

  if not exists (
    select 1 from public.zbowl_entries b
    join public.zbowl_entry_payments p on p.bracket_id = b.id
    where b.id = 'b1000000-0000-4000-8000-000000000002'
      and b.user_id = 'a1000000-0000-4000-8000-000000000003'
      and b.display_name = 'Retained football entry' and b.picks = '{}'::jsonb and b.tiebreaker_total = 45 and p.is_paid
  ) then raise exception 'Locked Z-Bowl transfer failed to preserve picks or payment'; end if;
end;
$$;
reset role;

set local role service_role;
update public.brackets set user_id = null
where id = 'b1000000-0000-4000-8000-000000000004'
  and user_id = 'a1000000-0000-4000-8000-000000000003';

update public.zbowl_entries set user_id = null
where id = 'b1000000-0000-4000-8000-000000000002'
  and user_id = 'a1000000-0000-4000-8000-000000000003';

do $$
begin
  if not exists (
    select 1 from public.brackets b join public.tournament_entries r on r.bracket_id = b.id
    where b.id = 'b1000000-0000-4000-8000-000000000004'
      and b.user_id is null and r.owner_user_id is null and not b.is_primary and b.tiebreaker_total = 143
  ) or not exists (
    select 1 from public.brackets b join public.bracket_payments p on p.bracket_id = b.id
    where b.id = 'b1000000-0000-4000-8000-000000000001' and b.is_primary and p.is_paid
  ) then raise exception 'ZMM unlink or primary promotion failed'; end if;

  if not exists (
    select 1 from public.zbowl_entries b join public.zbowl_entry_payments p on p.bracket_id = b.id
    where b.id = 'b1000000-0000-4000-8000-000000000002'
      and b.user_id is null and b.picks = '{}'::jsonb and b.tiebreaker_total = 45 and p.is_paid
  ) then raise exception 'Z-Bowl unlink failed to preserve the bracket or payment'; end if;
end;
$$;
reset role;

-- Commissioner deletion removes the selected bracket and its dependent rows,
-- but not its account or other entries. Roll back all fixtures after testing.
insert into public.brackets (id, user_id, season_year, display_name, picks, tiebreaker_total)
values ('b1000000-0000-4000-8000-000000000005', 'a1000000-0000-4000-8000-000000000003',
  2001, 'Remaining receiving account entry', '{}', 144);

set local role service_role;
delete from public.brackets
where id = 'b1000000-0000-4000-8000-000000000001'
  and user_id = 'a1000000-0000-4000-8000-000000000003';

delete from public.zbowl_entries
where id = 'b1000000-0000-4000-8000-000000000002' and user_id is null;
reset role;

do $$
begin
  if exists (select 1 from public.brackets where id = 'b1000000-0000-4000-8000-000000000001')
    or exists (select 1 from public.bracket_payments where bracket_id = 'b1000000-0000-4000-8000-000000000001')
    or exists (select 1 from public.tournament_entries where bracket_id = 'b1000000-0000-4000-8000-000000000001')
    or not exists (select 1 from public.brackets where id = 'b1000000-0000-4000-8000-000000000005'
      and user_id = 'a1000000-0000-4000-8000-000000000003' and is_primary and tiebreaker_total = 144)
    or not exists (select 1 from auth.users where id = 'a1000000-0000-4000-8000-000000000003') then
    raise exception 'ZMM delete failed to remove only the intended bracket or promote the next primary';
  end if;

  if exists (select 1 from public.zbowl_entries where id = 'b1000000-0000-4000-8000-000000000002')
    or exists (select 1 from public.zbowl_entry_payments where bracket_id = 'b1000000-0000-4000-8000-000000000002')
    or not exists (select 1 from public.zbowl_seasons where season_key = 'retention-fixture') then
    raise exception 'Z-Bowl delete failed to remove only the intended bracket and its payment';
  end if;
end;
$$;
