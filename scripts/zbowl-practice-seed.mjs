// Emit a repeatable practice seed; no network requests or database writes here.
import { readFileSync } from "node:fs";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/zbowl-2025-practice.json", import.meta.url)));
const json = JSON.stringify(fixture);
if (json.includes("$fixture$")) throw new Error("Unexpected SQL delimiter in the fixture");

process.stdout.write(`
with fixture as (
  select $fixture$${json}$fixture$::jsonb as config
), times as (
  select
    (select min((item->>'source_kickoff_at')::timestamptz)
     from fixture, jsonb_array_elements(config->'games') as item
     where (item->>'round_number')::int = 0) as original_first_bowl,
    (date_trunc('day', now() at time zone 'America/New_York') + interval '7 days 20 hours')
      at time zone 'America/New_York' as practice_first_bowl
), practice_season as (
  insert into public.zbowl_seasons (season_key, season_year, label, is_practice, published, entries_lock_at)
  select config->>'season_key', (config->>'season_year')::int, config->>'label', true, true, practice_first_bowl
  from fixture cross join times
  on conflict (season_key) do nothing
  returning season_key, entries_lock_at
)
insert into public.zbowl_games (
  season_key, game_key, espn_event_id, title, kickoff_at, broadcast, venue, round_number,
  sort_order, top_team, bottom_team, top_from, bottom_from, is_championship
)
select
  practice_season.season_key, g.game_key, g.espn_event_id, g.title,
  practice_season.entries_lock_at + (g.source_kickoff_at - times.original_first_bowl),
  g.broadcast, g.venue, g.round_number, g.sort_order,
  g.top_team, g.bottom_team, g.top_from, g.bottom_from, g.is_championship
from practice_season cross join fixture cross join times
cross join lateral jsonb_to_recordset(config->'games') as g(
  game_key text, espn_event_id text, title text, source_kickoff_at timestamptz, broadcast text, venue text,
  round_number integer, sort_order integer, top_team jsonb, bottom_team jsonb, top_from text,
  bottom_from text, is_championship boolean
);
`);
