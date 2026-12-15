# Need more time

A crew member who is linked to a login can ask for more hours on today's assignment. An admin or ops user approves or denies it from The Shop or the Talent page. Nothing here adds a page or a nav item.

## Who is who

`shop_talent.auth_user_id` already points at `auth.users`. This change makes that link unique and adds `shop_talent.is_leader` (default false).

On the Talent page, an admin opens the existing person editor and can:

- mark the person as a leader
- pick an existing login by email (`admin_users_list`)
- or paste an email (`admin_link_crew_by_email`)

Shop Floor (`mobile.html`) finds the crew row with `auth.uid()`. A leader sees the leader screens. Everyone else who is linked sees My Tasks Today. A login with no crew row gets: "Your user profile is not linked to a shop floor record." The old Demo View switch is gone.

Leaders can read the team's requests. Only `is_ops()` (which includes admins) can approve or deny.

## Asking

On each task card in My Tasks Today and Shop Floor Tasks, **Need more time** opens a form: hours, a category (`ran_long`, `material_issue`, `rework`, `client_change`, `site_condition`, `other`), and a short reason. The button is highlighted when `actual_hours` is at least 80% of the assignment hours. The card shows the latest request status. A leader also sees the team's pending requests.

The insert is allowed only for the signed-in person's own `talent_id`, and it starts as `pending`. A person can cancel their own pending request. They cannot set the review fields. That is enforced by `guard_time_extension_request()`, not only by the row policies.

## Reviewing

The Shop and the Talent page each have a Requests panel with a pending count. Approve or deny calls `review_time_extension` (admin/ops only):

- Deny stores the note.
- Approve adds the approved hours onto `task_assignments.hours` and requires a cause of `internal` or `external`.
- If the cause is external and the reviewer checks the box, the function inserts a **draft** change order on the phase 1 table. The existing numbering trigger assigns `CO-NNN`. It does not approve the order or sign it.
- If the assignment date is on or after the task `end_date`, the function writes a `project_date_changes` row (`field_changed = end_date`) with the reviewer's cause. It does not move the task date.

## Notifications

After a request is saved, the Shop Floor page calls `POST /api/push`. After a review, the panel calls the same route for the requester. The route uses `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and optional `VAPID_SUBJECT`. If those are unset, the route returns `{ skipped: true }` and the panels still work. Subscriptions live in `push_subscriptions` (own rows only, no anon). The route uses the existing `SUPABASE_SERVICE_ROLE_KEY`. It does not add `pg_net`, `pg_cron`, or a new key.

Set the three VAPID variables on the Vercel project before expecting a phone notification. Browsers still have to allow notifications.

## Apply

Run `supabase/migrations/20261216001000_time_extension_requests.sql` after review, then ship the app. The new tables have no grant for `anon`.

## Revert

```sql
drop trigger if exists time_extension_requests_guard on public.time_extension_requests;
drop trigger if exists shop_talent_guard_link on public.shop_talent;
drop function if exists public.review_time_extension(uuid, text, text, text, numeric, boolean);
drop function if exists public.guard_time_extension_request();
drop function if exists public.guard_shop_talent_link();
drop function if exists public.admin_link_crew_by_email(integer, text);
drop function if exists public.current_talent_id();
drop table if exists public.push_subscriptions;
drop table if exists public.time_extension_requests;
drop index if exists public.shop_talent_auth_user_id_key;
alter table public.shop_talent drop column if exists is_leader;
```

Hours already added to `task_assignments`, draft change orders, and `project_date_changes` rows written by an approval stay in place. Remove those by hand if a specific approval should be undone.
