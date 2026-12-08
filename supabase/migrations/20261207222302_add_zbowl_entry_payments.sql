-- Separate Z-Bowl collection records from March Madness bracket payments.
create table if not exists public.zbowl_entry_payments (
  bracket_id uuid primary key references public.zbowl_entries(id) on delete cascade,
  is_paid boolean not null default false,
  amount_cents integer not null default 1000 check (amount_cents >= 0),
  payment_method text check (payment_method is null or char_length(btrim(payment_method)) between 1 and 50),
  note text check (note is null or char_length(note) <= 500),
  paid_at timestamptz,
  marked_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (is_paid = (paid_at is not null))
);

create index if not exists zbowl_entry_payments_marked_by_idx
  on public.zbowl_entry_payments(marked_by) where marked_by is not null;

alter table public.zbowl_entry_payments enable row level security;
revoke all on table public.zbowl_entry_payments from public, anon, authenticated;
grant select, insert, update on table public.zbowl_entry_payments to service_role;
