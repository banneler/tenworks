# Change orders and date changes

Project detail is the only place that asks why a date moved. Schedule and Talent drags do not prompt and do not write this log.

## Date change

Saving a project with a new start date or due date opens a short dialog. The person picks Internal or External and writes a reason. The save then writes one `project_date_changes` row per field. Cancel leaves the project unsaved.

If the cause is External, **Start a change order** opens the change-order form with that reason and the schedule impact in days already filled in.

## Change order

Each project numbers its own orders `CO-001`, `CO-002`, and so on.

1. **Draft** — created from Project detail.
2. **Pending approval** — submitted from the draft.
3. **Approved** — an admin (`is_admin` on the account, which is how Drew approves) approves it. The database rejects this step for anyone else.
4. **Sent to client** — an admin sends the approved order to the customer portal. Once an order is approved, sent, or signed, a non-admin cannot change the row at all. Number, project, approval, and signature columns stay fixed even on a draft, except the portal may record the client's name and time. An admin can edit and delete. A non-admin can delete only a draft or a request for approval. The customer signature still goes only through the portal.
5. **Client approved** or **Client rejected** — the customer types their name on `status.html` and approves or declines. That sign-off only runs through `portal_sign_change_order`, which checks the project token or the contact portal token.

**Revised total** adds the original contract value and change orders in **approved** or **client approved** only. Drafts, pending orders, sent orders, and rejected orders stay off the total.

## Customer portal

`status.html?token=` and `status.html?portal=` list change orders in **sent to client** for that project only. Anonymous users cannot read `project_change_orders` directly. Apply `supabase/migrations/20261215230000_change_orders_and_date_log.sql` before deploying the app that uses these columns.

## Project manager and folder

Project detail stores a Project Folder (OneDrive) https link and a project manager from shop talent. The portal shows that manager. If the field is empty, it falls back to the older project-contact lookup.
