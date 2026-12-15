# Crew suggestions

The Talent page can suggest who should take unassigned work. It does not schedule anyone by itself. Drew, an admin, or ops accepts, swaps, or rejects the suggestion. An alternative is labeled as such and can only replace that suggestion through Swap. Accept and swap call the same assignment write as dropping a task on the matrix, and they stop if the task's remaining hours are already covered.

There is no new page and no new nav item. There is no model call, no extension, and no scheduled job.

## Suggest crew

The button is on Talent, for admin and ops. Pick a date range. The list is the unassigned tasks already in the staging lane, including a project filter if one is on.

A person is skipped when they are inactive, a ZZ test name, on PTO, or Unavailable that day. The hours offered are whatever is left of `hours_per_week / 5` after that day's bookings and after hours already planned for earlier tasks in the same run. A task with a predecessor is not offered before that predecessor's end date. If the predecessor has no end date, the task is skipped. When anyone has a skill for the task's trade, only those people are offered.

Ranking uses trade and task history, the same project, the same client, time already spent on that task, proficiency and primary skill, and who is less booked. History counts only real assignment rows. Names that start with `ZZ ` are left out of the count and never suggested. With little history, skill, open capacity, and the trade seed carry the rank. The seed table starts empty. An admin can edit it from Trade seeds on the same page. Ops cannot. Drew fills it later.

Each suggestion is one person, one date, and one hour amount, with a short reason such as "worked welding 14 days this quarter, free Tue".

## Log

`schedule_suggestions` stores the suggestion and the outcome: `accepted`, `swapped`, or `rejected`, and who decided. A swap also stores the person who was actually scheduled. Crew cannot insert or update these rows. `is_ops()` is checked by row security and by `guard_schedule_suggestion`. The guard stamps `decided_by` from the signed-in user.

`schedule_trade_seeds` is the optional trade-to-person list. It is created with no rows. `is_admin()` is required to change it.

Neither table is granted to `anon`. Authenticated and service_role receive select, insert, update, and delete. The guard functions are not granted to authenticated.

## Apply

Run `supabase/migrations/20261216030000_schedule_suggestions.sql` after review. It is not applied from this change.

## Revert

```sql
drop trigger if exists schedule_trade_seeds_guard on public.schedule_trade_seeds;
drop trigger if exists schedule_suggestions_guard on public.schedule_suggestions;
drop function if exists public.guard_schedule_trade_seed();
drop function if exists public.guard_schedule_suggestion();
drop table if exists public.schedule_trade_seeds;
drop table if exists public.schedule_suggestions;
```
