-- Bring existing projects in line with the canonical URL without replacing
-- an intentionally configured, different URL (for example, in development).
alter table public.tournament_communications_config
  alter column app_url set default 'https://zeronagames.vercel.app';

update public.tournament_communications_config
set app_url = 'https://zeronagames.vercel.app', updated_at = now()
where app_url ~* '^https://zmm-eta[.]vercel[.]app/?$';
