# QuickBooks time sync

Approved time entries can be pushed to QuickBooks Online as TimeActivity rows. The Intuit app belongs to Ten Works. This change does not ship credentials. Until `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET`, `QBO_ENV` (`sandbox` or `production`), and `QBO_REDIRECT_URI` are set on Vercel, every QuickBooks route returns "QuickBooks is not configured" and Shop Settings shows "QuickBooks not connected".

There is no new page and no new nav item. Admins connect, map, and sync from Shop Settings.

## Connection

Connect and disconnect are admin only. Tokens are written with the service role into `qbo_connections`. That table has no grant for `anon` or `authenticated`. The browser never receives an access token or a refresh token. Access tokens are refreshed when they are within five minutes of expiry.

## What syncs

The batch is approved `time_entries` whose `qbo_time_activity_id` is empty. Vercel cron calls `GET /api/qbo/sync` at `0 13 * * 1` (Monday 13:00 UTC, which is 7:00 AM Central Standard Time) with `Authorization: Bearer $CRON_SECRET`. The check hashes both sides before `timingSafeEqual`. An admin can also press Sync now.

A person or project with no mapping is skipped and listed on the sync run. Nothing is guessed. If QuickBooks already has an activity whose description contains `tenworks:{entry id}`, that id is saved and a second activity is not created. `qbo_time_activity_id` and `qbo_synced_at` are set only after that success. The service role may write those columns. A signed-in user cannot change them.

## Settings Drew still needs to confirm

`qbo_settings` starts as payroll target `employee`, `billable` false, and job mapping `customer_only`. An admin can change them:

- Payroll target `employee` or `vendor`. The person map has to use that same kind.
- Billable true sends `BillableStatus` `Billable`. False sends `NotBillable`.
- Job mapping `customer_only` or `customer_job` sends `CustomerRef`. `qbo_projects` sends `ProjectRef`.

## actual_hours

The Shop Floor leader Update button, and the project task hour box, no longer add hours onto `actual_hours` when that task already has an approved time entry. Those hours belong on a time entry. Status-only saves still work. Adding hours on a task with no approved entries still updates `actual_hours` the way it did before.

## Apply

Run `supabase/migrations/20261216050000_qbo_time_sync.sql` after review. It is not applied from this change. Set the four `QBO_*` variables and `CRON_SECRET` before connecting.

## Revert

```sql
drop table if exists public.qbo_sync_runs;
drop table if exists public.qbo_project_links;
drop table if exists public.qbo_talent_links;
drop table if exists public.qbo_settings;
drop table if exists public.qbo_connections;
```

Remove the `/api/qbo/sync` cron from `vercel.json` in the same revert. Synced QuickBooks activities are not deleted from Intuit by this revert. `guard_time_entry` from this migration can be restored by reapplying `20261216040000_time_entries.sql`'s function if the QuickBooks columns should be cleared on user edits again.
