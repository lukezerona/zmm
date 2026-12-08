# Z-Bowl development preview

- Sign in on localhost with a **ZMM Dev** account, then select **Bowl Games** from the Games menu to open Tournament Central (`/z-bowl`). Choose **Make picks** or open `/bowl-game-selection` directly. Bowl history lives at `/z-bowl/history`.
- The new migration creates Z-Bowl seasons, matchups, and family entries. The database enforces account ownership, valid team paths, and the season's cutoff. Early drafts are allowed; only completed picks and a championship total count as a finished entry.
- The development fixture is a sample, not a live season. It uses six non-playoff bowls and all 11 playoff matchups from the 2025–26 postseason, sourced from ESPN's individual scoreboard dates. The [CFP archive](https://collegefootballplayoff.com/sports/2026/1/27/cfp-recap-2526) supplies the advancement tree. Actual historical kickoff intervals are retained, but the first bowl is shifted forward for testing and no scores are loaded.
- The practice seed is installed **only on ZMM Dev**. `node scripts/zbowl-practice-seed.mjs` prints its SQL, without connecting to a project. Run the SQL manually only against a database designated for practice; existing practice deadlines, data, and entries are not overwritten.
- `node --test scripts/verify-zbowl.mjs` checks the 12-/24-team scoring, advancement, tiebreaking, and kickoff behavior.

A real season still needs its published schedule and a CFP feeder map for that season. Do not seed the practice fixture in production. Score sync does not send notifications.

Tournament Central uses `get_zbowl_standings` for signed-in players. The roster is visible for published seasons, but the database only includes picks and the tiebreaker after that season's cutoff. The entries table remains owner-only. Apply the standings migration to the intended Supabase project before deploying a build that uses Tournament Central.

The **Spreadsheet** view (`/z-bowl/spreadsheet`) uses the same standings feed and becomes available once entries lock. `?season=2025` opens a completed season; Brackets and Commissioner links preserve that archive year. Rain Man projections are calculated in the browser and never write to entries, scores, or standings.

The existing commissioner account can open Z-Bowl bracket payments from Tournament Central, History, or the picks editor. Apply `migrations/20261207222302_add_zbowl_entry_payments.sql` before enabling those tools in another environment. Payment details are stored separately from ZMM and are only accessible through the commissioner API; noting a payment does not send an email or transfer money.

Apply `migrations/20261207224306_expose_zbowl_payment_due_status.sql` after the payment table migration to show Payment Due on Tournament Central. The signed-in standings response exposes only the boolean payment status, never amounts, methods, or notes.

## ESPN schedule import and score sync

1. Install `cron/install_zbowl_scoreboard_transport.sql` and `cron/install_zbowl_live_lifecycle.sql`, deploy the `sync-zbowl-games` Edge Function, then run `cron/schedule_zbowl_espn_sync.sql` on the intended project. The jobs use the existing ESPN project URL and secret API key stored in Vault. The function accepts service-to-service requests only.
2. Create an unpublished, non-practice season and provide its CFP games (including ESPN event IDs and feeder links), either in that season or in a template for the same year. The importer adds ESPN's eligible non-playoff bowls, excludes the Celebration Bowl, and refuses a CFP schedule that disagrees with the supplied map. It sets the deadline to the earliest included kickoff. It never writes to a practice season or replaces a schedule with saved entries.
3. POST a `load` request to the function. For the historical Dev rehearsal, use `{"mode":"load","seasonKey":"2025-espn","templateSeasonKey":"2025-replay","startDate":"20251213","endDate":"20260120"}`. Add `"dryRun":true` to check counts and the deadline without writing. The importer calls ESPN by individual Eastern calendar day because the college football feed rejects range queries.
4. Publish a real season when its schedule is ready. As in ZMM, an hourly season manager activates the 15-second score job during the tournament window. The window starts on the first kickoff's Eastern calendar day and allows the last game to run past midnight. The job skips ESPN on days without scheduled/live games, follows overnight games, and switches itself off on the next tick after the championship is final or the window expires. Use `{"mode":"sync","seasonKey":"…"}` to backfill a non-practice season or recover missed results. Re-running sync does not write unchanged scores or downgrade finals.
5. Tournament Central listens for published score and season changes through Realtime. Visible, online tabs have a 30-second fallback while games are unfinished; finished seasons and history show stored results without score polling. RPC and publication access does not expose picks.

The historical ESPN load uses a separate `2025-espn` season in ZMM Dev. It can be published to History: a published practice replay remains the default while there is no open or underway official season. The 2026 season is not affected by this test.
