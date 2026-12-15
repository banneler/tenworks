# Scope baseline and note flags

Each project can keep one scope baseline. A new note is compared with that baseline. Gemini only answers a fixed JSON shape. The app stores a flag when the note looks out of scope or unclear, and only then. The model never creates a change order.

There is no new page and no new nav item. Email is not scanned yet. The table allows `source_type = email` so a later source can use the same row.

## Baseline

`project_scope_baselines` has one row per project. Launch copies `scope_finishes`, `exclusions`, and `deliverables` from the linked proposal. If that text is empty, the project description is the scope. Admin or ops can read and edit it on the project Overview, and can lock it. A locked baseline rejects text edits until it is unlocked.

`backfill_project_scope_baselines()` fills projects that have no row yet, from the proposal narrative or the description. There are no existing projects to fill right now. An admin or ops user can run it after this migration is applied.

## Note scan

Saving a project note calls `POST /api/ai` with `{ "action": "scan-note-scope", "project_id", "note_id" }`. The route checks the signed-in user, checks that the note is on that project, and refuses the scan when that user has already scanned 20 notes in the last hour on this server. If the project has no baseline text, the scan is skipped. If Gemini is unset or the JSON is invalid, nothing is stored.

A row is stored only when `in_scope` is `no` or `unclear` and `confidence` is at least 0.5. The unique key is `source_type` + `source_id`, so the same note is not flagged twice.

The morning shop briefing also scans notes created since the last briefing (or the last 24 hours if there has not been one), up to 20 notes, and adds open flags to the shop briefing as kind `scope_flag`.

## Review

On the Project Log, an open flag shows "Possible scope change: needs review", the quoted evidence, **Draft change order**, and **Dismiss**. Draft change order inserts a draft on the existing change-order table and links it. Dismiss leaves the note in place. The team can change only the status and the review fields. Inserts come from the server.

## Apply

Run `supabase/migrations/20261216020000_scope_baselines_and_flags.sql` after review, then merge. It is not applied from this change. Neither table is granted to `anon`.

`GEMINI_API_KEY` is the same key the other AI actions use. No new service-role key.

## Revert

```sql
drop trigger if exists scope_flags_guard on public.scope_flags;
drop trigger if exists project_scope_baselines_guard on public.project_scope_baselines;
drop function if exists public.guard_scope_flag();
drop function if exists public.guard_project_scope_baseline();
drop function if exists public.backfill_project_scope_baselines();
drop table if exists public.scope_flags;
drop table if exists public.project_scope_baselines;
```

Shop briefing rows with kind `scope_flag` stay until dismissed. Delete those by hand if a flag should disappear with this revert:

```sql
delete from public.shop_insights where kind = 'scope_flag';
```
