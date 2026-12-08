# ZMM bracket reminders

This Edge Function reminds accounts that still need to start or finish a bracket.

## Schedule

Supabase Cron invokes the function every 15 minutes. The function only sends while
bracket entry is open and one of these deadline-relative reminders is due:

For accounts with at least one unfinished bracket:

- two calendar days before lock at 7:00 PM Eastern;
- one calendar day before lock at 7:00 PM Eastern;
- lock day at 9:00 AM Eastern, or three hours before lock when the deadline is
  earlier than noon.

For accounts with a completed ZMM profile and no bracket for the current season,
the first run at or after 24 hours before lock sends a **Start your bracket**
email. A stored blank bracket counts as unfinished, not unstarted. The no-bracket
variant stops being eligible when the final reminder window begins.

Deliveries are recorded in `public.bracket_reminder_deliveries`. The unique
season/account/stage key plus Brevo's idempotency header prevents duplicate
messages, and a failed delivery is retried at most three times.
The 24-hour email uses the same day-before delivery slot as the unfinished-bracket
reminder so starting a bracket after receiving it doesn't cause a second
day-before email. Apply the `allow_no_bracket_reminder` migration before deploying
the updated function.

## Secrets

The function reuses the production secrets already used by the ESPN monitor:

- `BREVO_API_KEY`
- `ZMM_ALERT_FROM_EMAIL` (optional; falls back to the current Brevo sender)
- `ZMM_ALERT_EMAIL_TO` (optional reply-to fallback)

Optional reminder-specific overrides:

- `ZMM_REMINDER_REPLY_TO`
- `ZMM_APP_URL`
- `ZMM_LOGO_URL`

## Preview

POST a secret-authenticated request with:

```json
{ "mode": "preview", "stage": "early" }
```

Valid stages are `early`, `tomorrow`, `final`, and `not-started`. Preview mode returns the exact
subject, plain text, and HTML without sending an email or writing a delivery row.
