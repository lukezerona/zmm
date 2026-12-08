# ESPN game synchronization

This Edge Function imports NCAA Men's Basketball Championship games from the
ESPN site scoreboard endpoint. It is backend-only and does not change the ZMM
website UI.

## Request modes

- `{ "mode": "auto" }` imports the current Eastern Time date.
- `{ "mode": "date", "date": "20260319" }` imports one date.
- `{ "mode": "range", "startDate": "20260317", "endDate": "20260407" }`
  performs a backfill of up to 45 days.

The function requires a Supabase secret API key in the `apikey` request header.
It filters ESPN events to headlines beginning with
`NCAA Men's Basketball Championship`, normalizes known tournament round names,
and writes only new or changed game rows.

The importer does not assume a fixed tournament size. Known historical round
names are normalized, every opening/play-in format uses `round_code = PLAY_IN`
and `is_play_in = true`, and an unfamiliar future round is retained as
`UNCLASSIFIED` with its original ESPN headline. Seeds are not capped at 16.
This lets format changes arrive in the database without silently dropping games.

## Administrator email alerts

The function sends a ZMM-branded Brevo email to `luke.zerona@gmail.com` when:

- ESPN or Supabase causes the synchronization to fail;
- an NCAA tournament event is skipped because required fields are missing; or
- ESPN publishes a tournament round name that ZMM does not recognize.

The email includes the exact error, the stage where it happened, the likely
cause, the ESPN date scope, recommended manual checks, and a link to the Edge
Function logs. Identical alerts are limited to one every six hours. The database
stores the last alert signature and Brevo also receives an idempotency key, so a
15-second Cron failure cannot create a flood of duplicate messages.

Before deploying, create a **Brevo API key** (this is different from the SMTP
password used by Supabase Auth), then add it under **Supabase Dashboard → Edge
Functions → Secrets**:

- `BREVO_API_KEY` — required Brevo API key.
- `ZMM_ALERT_EMAIL_TO` — optional recipient override; defaults to
  `luke.zerona@gmail.com`.
- `ZMM_ALERT_FROM_EMAIL` — optional verified Brevo sender override; defaults to
  `luke.zerona@11697146.brevosend.com`.
- `ZMM_ALERT_FROM_NAME` — optional sender-name override; defaults to
  `ZMM Tournament Monitor`.

Secrets stay inside the Edge Function and must never use a `NEXT_PUBLIC_`
prefix. After the secrets are saved, invoke the protected function with
`{ "mode": "test-alert" }` to send one test message without creating a fake
sync error.

## Seasonal activation

The `discover-tournament-season` Edge Function reads the NCAA's official men's
Opening Round and Final Four schedule. Deploy it and install
`supabase/cron/schedule_tournament_season_discovery.sql` to refresh the upcoming
season in `public.espn_sync_config` automatically. It preserves existing dates
if a schedule is missing or inconsistent and leaves test overrides alone. A
secret-authenticated request with `{ "mode": "preview", "seasonYear": 2028 }`
checks the discovered dates without writing to the database.

Provision `supabase/cron/install_espn_scoreboard_transport.sql` before enabling
the release watcher. It gives the production discovery and game-import
functions a service-role-only connection to the ESPN scoreboard through the
database, which can reach ESPN when direct Edge requests are rejected.

Install `supabase/cron/schedule_selection_sunday_sync.sql` to import the full
Round of 64 across the first-round game days. Also install
`supabase/cron/schedule_espn_bracket_release_watch.sql` to look for the published
field independently of the NCAA calendar. In March and April, it checks the
ESPN scoreboard every 30 minutes until the imported field reaches tipoff.
If all 32 correctly seeded matchups are visible but the configured window
doesn't cover them, it starts the import window without waiting for NCAA
calendar discovery. Test a past scoreboard without writing anything with
`{ "mode": "espn-preview", "scanDate": "2026-03-15" }`.

The bracket deadline remains the earliest Round of 64 tipoff from ESPN. The lightweight
`manage-espn-sync-season` job activates the 15-second ESPN poller, the official
NCAA region-pairing sync, and Cron-history cleanup in their respective windows.

The official bracket page can return HTTP 404 before the NCAA publishes it.
When no official pairings have been imported for that season, the function
returns HTTP 202 for that page response without sending an alert. An asset
404 or a page 404 after official pairings were imported still alerts. Install
`supabase/cron/schedule_ncaa_pairing_retries.sql` to keep the hourly checks
active past the usual cutoff while pairings are missing, up to the end of the
configured season.

For a production check without saving pairings or sending mail, make a
secret-authenticated `GET` request to `sync-espn-games?mode=pairings-preview`.
This uses the same NCAA lookup as the hourly job and suppresses all alerts.

When ESPN marks the championship final, the Edge Function calls
`finalize_tournament_sync`. That disables the configuration and deactivates
the in-season jobs. Season discovery re-enables the configuration when it
rolls forward to a new year; the hourly manager remains active year-round.
