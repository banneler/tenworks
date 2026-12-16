# Time entries

Crew log their own hours against a task. A leader, admin, or ops user approves or rejects the week from the Talent page. Nothing in this change talks to QuickBooks. `qbo_time_activity_id` and `qbo_synced_at` are empty columns for that later sync.

There is no new page and no new nav item.

## Who can do what

A crew login is the `shop_talent` row whose `auth_user_id` is `auth.uid()`. They can insert an open entry for themselves, and they can edit it while it is `open` or `submitted`. They cannot approve, reject, or edit an approved or rejected row.

A reviewer is `is_ops()` (admin or ops) or a leader (`shop_talent.is_leader` on the linked row). That is the same leader test that lets a leader read time-extension requests. Leaders can approve these entries. Approving a time extension is still admin or ops only.

`review_time_entry` is the only way to approve or reject. It sets `tenworks.time_entry_review` for that transaction. A normal update cannot move a row to `approved` or `rejected`. An approved row is locked.

## Hours

A timer stores `start_at` and, when stopped, `end_at`. The database computes `hours` from those timestamps. A manual entry leaves the timestamps empty and stores `hours`. Either way the value has to be greater than 0 and at most 24. One person can have one open timer.

Shop Floor (`mobile.html`) shows today's total, starts and stops a timer on an assigned task, and adds or edits a manual entry for the day. The old task Update button on the leader screen still adds hours straight onto `project_tasks.actual_hours`. That path is separate. Do not use it for the same hours you also approve here.

## actual_hours

Approving an entry adds its hours onto `project_tasks.actual_hours` once. It does not replace the column. Hours already typed on the project task, or added from the leader Update button, stay in place. The project task list still shows that column, plus the approved ledger total when there is one.

The Shop Floor "need more time" highlight uses whichever is larger: `actual_hours`, or this person's non-rejected entries on that task. A rejection is ignored. Logged time can light the button before anyone approves it.

## Apply

Run `supabase/migrations/20261216040000_time_entries.sql` after review. It is not applied from this change. `anon` has no grant.

## Revert

```sql
drop trigger if exists time_entries_guard on public.time_entries;
drop function if exists public.review_time_entry(uuid, text);
drop function if exists public.guard_time_entry();
drop function if exists public.is_time_entry_reviewer();
drop table if exists public.time_entries;
```

Hours already added to `project_tasks.actual_hours` by an approval stay there. Subtract them by hand if a specific approval should be undone.
