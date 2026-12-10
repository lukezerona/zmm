# Z-Bowl development preview

- Sign in on localhost with a **ZMM Dev** account, then select **Bowl Games** from the Games menu to open Tournament Central (`/z-bowl`). Choose **Make picks** or open `/bowl-game-selection` directly. Bowl history lives at `/z-bowl/history`.
- The new migration creates Z-Bowl seasons, matchups, and family entries. The database enforces account ownership, valid team paths, and the season's cutoff. Early drafts are allowed; only completed picks and a championship total count as a finished entry.
- The development fixture is a sample, not a live season. It uses six non-playoff bowls and all 11 playoff matchups from the 2025–26 postseason, sourced from ESPN's individual scoreboard dates. The [CFP archive](https://collegefootballplayoff.com/sports/2026/1/27/cfp-recap-2526) supplies the advancement tree. Actual historical kickoff intervals are retained, but the first bowl is shifted forward for testing and no scores are loaded.
- The practice seed is installed **only on ZMM Dev**. `node scripts/zbowl-practice-seed.mjs` prints its SQL, without connecting to a project. Run the SQL manually only against a database designated for practice; existing practice deadlines, data, and entries are not overwritten.
- `node --test scripts/verify-zbowl.mjs` checks the 12-/24-team scoring, advancement, tiebreaking, and kickoff behavior.

Official seasons use automatic discovery. Do not seed the practice fixture in production. The season discovery and score jobs do not send email unless the communications rollout below is enabled.

Tournament Central uses `get_zbowl_standings` for signed-in players. The roster is visible for published seasons, but the database only includes picks and the tiebreaker after that season's cutoff. The entries table remains owner-only. Apply the standings migration to the intended Supabase project before deploying a build that uses Tournament Central.

The **Spreadsheet** view (`/z-bowl/spreadsheet`) uses the same standings feed and becomes available once entries lock. `?season=2025` opens a completed season; Brackets and Commissioner links preserve that archive year. Rain Man projections are calculated in the browser and never write to entries, scores, or standings.

The existing commissioner account can open Z-Bowl bracket payments from Tournament Central, History, or the picks editor. Apply `migrations/20261207222302_add_zbowl_entry_payments.sql` before enabling those tools in another environment. Payment details are stored separately from ZMM and are only accessible through the commissioner API; noting a payment does not send an email or transfer money.

Apply `migrations/20261207224306_expose_zbowl_payment_due_status.sql` after the payment table migration to show Payment Due on Tournament Central. The signed-in standings response exposes only the boolean payment status, never amounts, methods, or notes.

## ESPN schedule import and score sync

1. Install `cron/install_zbowl_scoreboard_transport.sql` and `cron/install_zbowl_live_lifecycle.sql`, and apply the `publish_discovered_zbowl_season` migration. Deploy `sync-zbowl-games`, then install `cron/schedule_zbowl_espn_sync.sql` and `cron/schedule_zbowl_season_discovery.sql` on the intended Supabase project. The jobs use the existing ESPN project URL and secret API key in Vault; browser clients cannot run discovery or publish a season.
2. The hourly discovery job checks in late November and December until that year's official season publishes. It follows the CFP site's bracket or format links rather than using a fixed Selection Day or a year-specific URL. Missing pages and incomplete pairing details leave entries closed and are retried. The job uses the official feeder tree and ESPN's postseason scoreboard to verify the games independently. It excludes the Celebration Bowl and uses the earliest uncanceled included kickoff as the deadline.
3. Check with `{"mode":"discover","dryRun":true}` before enabling the cron if desired. Automatic publication makes the complete schedule and its cutoff visible in one database transaction. It won't overwrite a published season, replace saved entries, or open a new pool after kickoff. If the official source changes format and can't be verified, check the response and use the manual `load` path with a verified feeder map if needed. The importer requests individual Eastern calendar dates from ESPN.
4. As in ZMM, an hourly season manager activates the 15-second score job during the tournament window. The window starts on the first kickoff's Eastern calendar day and allows the last game to run past midnight. The job skips ESPN on days without scheduled/live games, follows overnight games, and switches itself off on the next tick after the championship is final or the window expires. Use `{"mode":"sync","seasonKey":"…"}` to backfill a non-practice season or recover missed results. Re-running sync does not write unchanged scores or downgrade finals.
5. Tournament Central listens for published score and season changes through Realtime. Visible, online tabs have a 30-second fallback while games are unfinished; finished seasons and history show stored results without score polling. RPC and publication access does not expose picks.
6. After the `sync_bowl_cutoff_and_field_alerts` migration and the updated Edge deployment, install `cron/schedule_zbowl_published_schedule.sql` to refresh kickoff times and detect confirmed cancellations or team replacements on the official schedule every 15 minutes. `{"mode":"schedule","dryRun":true}` reports what would change without saving anything. The displayed cutoff follows the earliest eligible kickoff in either direction. A confirmed replacement is flagged for review; the job does not transfer submitted picks to the replacement team.

The historical ESPN load uses a separate `2025-espn` season in ZMM Dev. It can be published to History: a published practice replay remains the default while there is no open or underway official season. The 2026 season is not affected by this test.

## Tournament email rollout

Z-Bowl uses the shared Brevo API key, commissioner contact settings, and API/SMTP
health checks. It has its own announcement approvals, reminder delivery records,
and six-hour per-mode sync-alert cooldown. Do not provision another Brevo key or
SMTP test recipient for this pool.

1. Apply the `zbowl_tournament_communications` and `gate_zbowl_email_delivery`
   migrations to the intended project.
2. Deploy `manage-tournament-launch`, `send-bracket-reminders`, and
   `sync-zbowl-games` with their shared source files. Deploy the Commissioner UI.
3. In the intended production project only, install
   `supabase/cron/schedule_zbowl_communications.sql`. Keep
   `tournament_communications_config.zbowl_emails_enabled` false in the
   shared commissioner row for preview-only checks. Set it to true in production
   only when ready for actual automated mail; the next eligible job may send
   immediately. Checking status or preview never sends.

The Z-Bowl Commissioner panel previews the announcement and only allows approval
after the official published schedule has passed checks and the review notification
has been accepted by Brevo. Approving sends to eligible Zerona Games accounts once,
not once per entry. Draft reminders are independent of the announcement: two days
before at 7 p.m. Eastern, the day before at 7 p.m. Eastern, and the last reminder at
the earlier of 9 a.m. Eastern on kickoff day or three hours before the cutoff.
Accounts with no saved Z-Bowl bracket get their version around 24 hours before
the cutoff. The day-before versions share one delivery slot. Reminders and
announcements stop at cutoff; preseason results, hidden schedules, and practice
replays are not used to decide who receives them.

After picks open, the existing launch check sends a commissioner-only email when
the approved field, kickoff times, or cutoff changes. The same change is not sent
on each poll, and later distinct changes can send a new notice. Reinstall the
communications schedule after this change so the check also runs during play.

Secret-authenticated preview requests:

- `manage-tournament-launch`: `{"mode":"preview","pool":"z-bowl"}`
- `send-bracket-reminders`: `{"mode":"preview","pool":"z-bowl","stage":"not-started"}`
  (also `early`, `tomorrow`, and `final`).

Run the mocked-delivery integration tests without credentials:
`node --test supabase/tests/zbowl-communications.test.cjs`.
