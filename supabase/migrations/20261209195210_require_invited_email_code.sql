-- A forwarded invite grants a setup session, not proof of mailbox access.
create table private.player_setup_mailbox_codes (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  digest text not null check (digest ~ '^[a-f0-9]{64}$'),
  issued_at timestamptz not null,
  expires_at timestamptz not null,
  send_window timestamptz not null,
  sends integer not null check (sends between 1 and 5),
  failures integer not null default 0 check (failures between 0 and 5)
);

alter table private.player_setup_mailbox_codes enable row level security;
revoke all on table private.player_setup_mailbox_codes from public, anon, authenticated, service_role;

create function private.issue_player_setup_mailbox_code(candidate_user uuid, candidate_email text, candidate_digest text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  issued_time timestamptz := clock_timestamp();
begin
  if candidate_digest is null or candidate_digest !~ '^[a-f0-9]{64}$' or not exists (
    select 1 from auth.users u
    where u.id = candidate_user and u.email = candidate_email
      and u.invited_at is not null and u.email_confirmed_at is not null
      and u.deleted_at is null and not u.is_sso_user
      and not exists (select 1 from public.profiles p where p.user_id = u.id)
  ) then
    return 'unavailable';
  end if;

  insert into private.player_setup_mailbox_codes as current_code
    (user_id, email, digest, issued_at, expires_at, send_window, sends, failures)
  values
    (candidate_user, candidate_email, candidate_digest, issued_time,
     issued_time + interval '10 minutes', issued_time, 1, 0)
  on conflict (user_id) do update
  set email = excluded.email,
      digest = excluded.digest,
      issued_at = excluded.issued_at,
      expires_at = excluded.expires_at,
      send_window = case when current_code.send_window <= issued_time - interval '1 hour'
        then issued_time else current_code.send_window end,
      sends = case when current_code.send_window <= issued_time - interval '1 hour'
        then 1 else current_code.sends + 1 end,
      failures = 0
  where current_code.issued_at <= issued_time - interval '1 minute'
    and (current_code.send_window <= issued_time - interval '1 hour' or current_code.sends < 5);

  if found then return 'issued'; end if;
  return 'rate_limited';
end;
$$;

create function private.check_player_setup_mailbox_code(candidate_user uuid, candidate_email text, candidate_digest text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  stored_digest text;
begin
  select c.digest into stored_digest
    from private.player_setup_mailbox_codes c
    where c.user_id = candidate_user and c.email = candidate_email
      and c.expires_at > clock_timestamp() and c.failures < 5
    for update;
  if not found then return false; end if;
  if stored_digest = candidate_digest then return true; end if;
  update private.player_setup_mailbox_codes
    set failures = failures + 1 where user_id = candidate_user;
  return false;
end;
$$;

create function public.issue_player_setup_mailbox_code(candidate_user uuid, candidate_email text, candidate_digest text)
returns text
language sql
security invoker
set search_path = ''
as $$
  select private.issue_player_setup_mailbox_code(candidate_user, candidate_email, candidate_digest);
$$;

create function public.check_player_setup_mailbox_code(candidate_user uuid, candidate_email text, candidate_digest text)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  select private.check_player_setup_mailbox_code(candidate_user, candidate_email, candidate_digest);
$$;

revoke all on function private.issue_player_setup_mailbox_code(uuid, text, text) from public, anon, authenticated;
revoke all on function private.check_player_setup_mailbox_code(uuid, text, text) from public, anon, authenticated;
revoke all on function public.issue_player_setup_mailbox_code(uuid, text, text) from public, anon, authenticated;
revoke all on function public.check_player_setup_mailbox_code(uuid, text, text) from public, anon, authenticated;
grant execute on function private.issue_player_setup_mailbox_code(uuid, text, text) to service_role;
grant execute on function private.check_player_setup_mailbox_code(uuid, text, text) to service_role;
grant execute on function public.issue_player_setup_mailbox_code(uuid, text, text) to service_role;
grant execute on function public.check_player_setup_mailbox_code(uuid, text, text) to service_role;

create function private.keep_invited_player_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.profiles p where p.user_id = old.id) then
    raise exception 'Finish account setup before changing the invitation email';
  end if;
  return new;
end;
$$;

revoke all on function private.keep_invited_player_email() from public, anon, authenticated, service_role;

create trigger keep_invited_player_email
before update of email on auth.users
for each row
when (old.invited_at is not null and new.deleted_at is null and old.email is distinct from new.email)
execute function private.keep_invited_player_email();

-- The mailbox challenge is consumed in the same transaction as the username
-- and password. If any part fails, even a concurrent username collision, the
-- delete rolls back so the mailbox code can still be used before it expires.
create or replace function private.complete_invited_player_setup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  requested_username text := new.raw_app_meta_data ->> 'zerona_setup_username';
  mailbox_proof text := new.raw_app_meta_data ->> 'zerona_setup_mailbox_proof';
begin
  if new.invited_at is null or new.email_confirmed_at is null or new.deleted_at is not null then
    raise exception 'Account is not eligible for invitation setup';
  end if;

  delete from private.player_setup_mailbox_codes c
    where c.user_id = new.id and c.email = new.email and c.digest = mailbox_proof
      and c.expires_at > clock_timestamp() and c.failures < 5;
  if not found then raise exception 'Verify the invited mailbox before finishing account setup'; end if;

  insert into public.profiles (user_id, username) values (new.id, requested_username);
  new.raw_app_meta_data := new.raw_app_meta_data - 'zerona_setup_username' - 'zerona_setup_mailbox_proof';
  return new;
end;
$$;
