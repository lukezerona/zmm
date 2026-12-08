-- Keep the sports' approval, retries, and reminder deduplication independent.
create table public.zbowl_launches
  (like public.tournament_launches including defaults including constraints including indexes);
alter table public.zbowl_launches
  add foreign key (approved_by) references auth.users(id) on delete set null;

create table public.zbowl_launch_deliveries
  (like public.tournament_launch_deliveries including defaults including constraints including indexes);
alter table public.zbowl_launch_deliveries
  add foreign key (season_year) references public.zbowl_launches(season_year) on delete cascade,
  add foreign key (user_id) references auth.users(id) on delete cascade;

create table public.zbowl_reminder_deliveries (
  id bigint generated always as identity primary key,
  season_year smallint not null check (season_year between 2000 and 2200),
  user_id uuid not null references auth.users(id) on delete cascade,
  reminder_stage text not null check (reminder_stage in ('early', 'tomorrow', 'final')),
  recipient_email text not null check (char_length(btrim(recipient_email)) between 3 and 320),
  bracket_ids uuid[] not null,
  bracket_names text[] not null,
  scheduled_for timestamptz not null,
  attempted_at timestamptz not null default now(),
  sent_at timestamptz,
  attempt_count smallint not null default 0 check (attempt_count between 0 and 3),
  idempotency_key uuid not null default gen_random_uuid() unique,
  brevo_message_id text,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (season_year, user_id, reminder_stage),
  check (cardinality(bracket_ids) = cardinality(bracket_names)
    and (cardinality(bracket_ids) > 0 or reminder_stage = 'tomorrow'))
);
create index zbowl_reminder_deliveries_user_id_idx on public.zbowl_reminder_deliveries(user_id);

create table public.zbowl_sync_email_alerts (
  scope text primary key check (scope in ('discover', 'auto', 'sync')),
  claimed_at timestamptz not null,
  sent_at timestamptz,
  last_error text not null,
  delivery_error text
);

create function public.claim_zbowl_sync_email_alert(p_scope text, p_error text)
returns timestamptz
language sql
security invoker
set search_path = ''
as $$
  insert into public.zbowl_sync_email_alerts as alerts (scope, claimed_at, last_error)
  values (p_scope, statement_timestamp(), left(p_error, 1000))
  on conflict (scope) do update
    set claimed_at = excluded.claimed_at, last_error = excluded.last_error,
        sent_at = null, delivery_error = null
    where alerts.claimed_at <= excluded.claimed_at - interval '6 hours'
  returning claimed_at;
$$;

alter table public.zbowl_launches enable row level security;
alter table public.zbowl_launch_deliveries enable row level security;
alter table public.zbowl_reminder_deliveries enable row level security;
alter table public.zbowl_sync_email_alerts enable row level security;

revoke all on table public.zbowl_launches, public.zbowl_launch_deliveries,
  public.zbowl_reminder_deliveries, public.zbowl_sync_email_alerts from public, anon, authenticated;
grant select, insert, update on table public.zbowl_launches, public.zbowl_launch_deliveries,
  public.zbowl_reminder_deliveries, public.zbowl_sync_email_alerts to service_role;
revoke all on sequence public.zbowl_reminder_deliveries_id_seq from public, anon, authenticated;
grant usage on sequence public.zbowl_reminder_deliveries_id_seq to service_role;
revoke all on function public.claim_zbowl_sync_email_alert(text, text) from public, anon, authenticated;
grant execute on function public.claim_zbowl_sync_email_alert(text, text) to service_role;
