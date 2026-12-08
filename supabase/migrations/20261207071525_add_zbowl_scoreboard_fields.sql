-- Optional scoreboard details: historical matchups may not have play-by-play.
alter table public.zbowl_games
  add column top_score integer check (top_score >= 0),
  add column bottom_score integer check (bottom_score >= 0),
  add column period smallint check (period > 0),
  add column clock text check (char_length(clock) between 1 and 16);
