-- The Admin Auth update saves the password and app metadata in one transaction.
-- Claim the username during that transaction, not in a second client request.
create or replace function private.complete_invited_player_setup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  requested_username text := new.raw_app_meta_data ->> 'zerona_setup_username';
begin
  if new.invited_at is null or new.email_confirmed_at is null or new.deleted_at is not null then
    raise exception 'Account is not eligible for invitation setup';
  end if;

  insert into public.profiles (user_id, username)
  values (new.id, requested_username);

  -- The unique constraints arbitrate concurrent requests, including two
  -- successful submissions trying to complete the same account.
  new.raw_app_meta_data := new.raw_app_meta_data - 'zerona_setup_username';
  return new;
end;
$$;

revoke all on function private.complete_invited_player_setup() from public, anon, authenticated, service_role;

create trigger complete_invited_player_setup
before update of raw_app_meta_data on auth.users
for each row
when (new.raw_app_meta_data ? 'zerona_setup_username')
execute function private.complete_invited_player_setup();

-- Direct Auth password changes must not bypass the paired write. Supabase
-- assigns its temporary password before verifying an original invite; only
-- enforce this rule for subjects that were already confirmed.
create or replace function private.require_invited_player_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.profiles p where p.user_id = new.id) then
    raise exception 'Finish account setup before changing the password';
  end if;
  return null;
end;
$$;

revoke all on function private.require_invited_player_profile() from public, anon, authenticated, service_role;

create constraint trigger require_invited_player_profile
after update on auth.users
deferrable initially deferred
for each row
when (
  old.invited_at is not null
  and old.email_confirmed_at is not null
  and new.encrypted_password is distinct from old.encrypted_password
  and nullif(new.encrypted_password, '') is not null
)
execute function private.require_invited_player_profile();

-- Creating the profile from the browser would defeat the paired write.
revoke insert on table public.profiles from authenticated;
drop policy if exists "Players can create their own profile" on public.profiles;

-- The request endpoint must not mail active or uninvited accounts. It needs
-- only a boolean, not access to the Auth user rows or credentials.
create or replace function private.can_resume_invited_player_setup(candidate_email text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from auth.users as u
    where u.email = lower(btrim(candidate_email))
      and u.invited_at is not null
      and u.deleted_at is null
      and not u.is_sso_user
      and not exists (select 1 from public.profiles p where p.user_id = u.id)
  );
$$;

create or replace function public.can_resume_invited_player_setup(candidate_email text)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select private.can_resume_invited_player_setup(candidate_email);
$$;

revoke all on function private.can_resume_invited_player_setup(text) from public, anon, authenticated;
revoke all on function public.can_resume_invited_player_setup(text) from public, anon, authenticated;
grant usage on schema private to service_role;
grant execute on function private.can_resume_invited_player_setup(text) to service_role;
grant execute on function public.can_resume_invited_player_setup(text) to service_role;
