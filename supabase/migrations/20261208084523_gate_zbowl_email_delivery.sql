-- This is a delivery control, not a secret. The config table remains service-only.
alter table public.tournament_communications_config
  add column zbowl_emails_enabled boolean not null default false;
