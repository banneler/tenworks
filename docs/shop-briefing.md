# Shop briefing

A morning pass over the shop. Deterministic rules find the issues. Gemini, when `GEMINI_API_KEY` is set, writes one paragraph from that list and does not add issues. The Shop page shows the paragraph and the open rows. There is no new page and no new nav item.

The run date is the calendar date in America/Chicago. The cron fires at 12:00 UTC, which is 6:00 AM Central Standard Time.

## What the rules check

Timeline: a task whose end date is before today and is not Completed; a project whose end date is today or within 7 days and still has open tasks; a task whose start date is before the predecessor's end date.

Schedule: a person booked over `hours_per_week / 5` on a day in the next 7 days, or booked at all on a PTO or unavailable day; a task starting in the next 7 days with no assignment; an open task with no trade.

Labor and materials: task or project actual hours above the estimate; a BOM line with allocated quantity below required, unless it is already Pulled; material spend above `material_budget` when both `material_budget` and `actual_material_spend` are present.

Change control: a date-change row with no cause; an external date change with no change order; a change order in `pending` or `pending_approval` older than 5 days; a pending time-extension request older than 1 day.

Each issue has one row, keyed for every status. Ack or Dismiss stays put on the next run when the finding is unchanged. Evidence is compared with keys sorted on both sides, so the order Postgres uses for jsonb does not look like a new finding. A longer wait on the same change order or time request stays acknowledged; that age is only in the title and detail. The row reopens when the severity changes or the change order's status changes. The morning paragraph is one row per run date and is replaced on Refresh now, not inserted again.

## How it runs

`GET /api/shop-briefing` is the Vercel cron. It hashes the Authorization header and `Bearer $CRON_SECRET` with SHA-256 and compares those digests. Set `CRON_SECRET` on the Vercel project. Vercel sends that header for the cron. If the secret is unset, the route returns 401.

`POST /api/ai` with `{ "action": "get-shop-briefing" }` runs the same pipeline for an admin or ops user. The Shop page button **Refresh now** is that call. Other signed-in people can read, acknowledge, and dismiss. They cannot start a run.

If `GEMINI_API_KEY` is missing, or Gemini returns nothing usable, the run still stores the rule findings and a plain count sentence. The config row is `ai_configs.function_id = shop-briefing`. The model id is the same `GEMINI_MODEL` default the other AI actions use. No new service-role key. No `pg_cron` or `pg_net`.

## Apply

Run `supabase/migrations/20261216010000_shop_insights.sql` after review, then merge. It is not applied from this change. `shop_insights` has no `anon` grant. Inserts from the browser are rejected; the server writes with the existing service role.

## Env

- `CRON_SECRET` — required for the 6 AM job. Generate a long random value and put the same name in the Vercel project. You do not paste it into the repo.
- `GEMINI_API_KEY` — already used by the CRM briefing. Optional for this job. Without it, the list is still saved.
- `GEMINI_MODEL` — optional, same override as the other AI routes.

## Revert

Remove the cron entry from `vercel.json`, then run:

```sql
drop trigger if exists shop_insights_guard on public.shop_insights;
drop function if exists public.guard_shop_insight();
drop table if exists public.shop_insights;
delete from public.ai_configs where function_id = 'shop-briefing' and user_id is null;
```
