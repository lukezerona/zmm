-- Retain per-invitation limits and the atomic setup trigger while Supabase
-- Auth delivers and verifies the OTP over the project's configured SMTP.
create function private.advance_player_setup_smtp_code(
  candidate_user uuid, candidate_email text, pending_digest text, proof_digest text,
  verified_issued_at timestamptz
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  challenge private.player_setup_mailbox_codes%rowtype;
begin
  if pending_digest is null or pending_digest !~ '^[a-f0-9]{64}$'
     or proof_digest is null or proof_digest !~ '^[a-f0-9]{64}$'
     or proof_digest = pending_digest then
    return 'invalid';
  end if;

  select c.* into challenge
  from private.player_setup_mailbox_codes c
  where c.user_id = candidate_user and c.email = candidate_email
  for update;

  if not found or challenge.expires_at <= clock_timestamp() then
    return 'invalid';
  end if;

  if verified_issued_at is not null then
    -- The server supplies this stamp only after Supabase Auth verifies
    -- the OTP. A concurrent resend can't be marked verified by an old attempt.
    if challenge.issued_at <> verified_issued_at or challenge.digest <> pending_digest
       or challenge.failures < 1 then
      return 'invalid';
    end if;
    update private.player_setup_mailbox_codes
    set digest = proof_digest, failures = 0
    where user_id = candidate_user;
    return 'verified';
  end if;

  if challenge.failures >= 5 then return 'invalid'; end if;
  if challenge.digest = proof_digest then return 'verified'; end if;
  -- Reserve an attempt before going to the provider, including for concurrent
  -- requests. Wrong guesses against an already verified code also count.
  update private.player_setup_mailbox_codes
  set failures = failures + 1
  where user_id = candidate_user;
  if challenge.digest <> pending_digest then return 'invalid'; end if;
  return challenge.issued_at::text;
end;
$$;

create function public.advance_player_setup_smtp_code(
  candidate_user uuid, candidate_email text, pending_digest text, proof_digest text,
  verified_issued_at timestamptz
)
returns text
language sql
security invoker
set search_path = ''
as $$
  select private.advance_player_setup_smtp_code(
    candidate_user, candidate_email, pending_digest, proof_digest, verified_issued_at
  );
$$;

revoke all on function private.advance_player_setup_smtp_code(uuid,text,text,text,timestamptz) from public, anon, authenticated;
revoke all on function public.advance_player_setup_smtp_code(uuid,text,text,text,timestamptz) from public, anon, authenticated;
grant execute on function private.advance_player_setup_smtp_code(uuid,text,text,text,timestamptz) to service_role;
grant execute on function public.advance_player_setup_smtp_code(uuid,text,text,text,timestamptz) to service_role;
