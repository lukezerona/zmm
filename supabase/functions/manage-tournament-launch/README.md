# ZMM tournament launch communications

This secret-authenticated Edge Function manages a two-step annual workflow:

1. Supabase Cron validates the announced 64-team field and official region
   pairings. Once ready, it sends the commissioner a review email.
2. The commissioner reviews the status and exact family email in the ZMM
   Commissioner screen, then explicitly approves delivery.

The family email is sent once per account, not once per bracket. Delivery rows and
Brevo idempotency UUIDs make retries safe.

The private `tournament_communications_config` row must be configured in each
Supabase environment. It intentionally is not seeded in source control so personal
contact information is not published in the repository.

## Production email check

After deploying the function and setting the commissioner address, run
`supabase/cron/schedule_email_health.sql` in the intended project. On Mondays
the job calls the secret-authenticated `email-health` mode, which sends one
test message to the commissioner through the same `BREVO_API_KEY` as the
launch and reminder emails. The job runs year-round. An accepted response
means Brevo accepted the message for delivery. Check the Brevo transactional
logs for delivery and the Edge Function logs for any provider errors.
