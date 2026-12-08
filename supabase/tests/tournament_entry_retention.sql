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
