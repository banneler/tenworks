# Scope baseline and note flags

Each project can keep one scope baseline. A new note is compared with that baseline. Gemini only answers a fixed JSON shape. The app stores a flag when the note looks out of scope or unclear, and only then. The model never creates a change order.

There is no new page and no new nav item. Email is not scanned yet. The table allows `source_type = email` so a later source can use the same row.

## Baseline

`project_scope_baselines` has one row per project. Launch copies `scope_finishes`, `exclusions`, and `deliverables` from the linked proposal. If that text is empty, the deal notes are stored on the baseline only, with source `deal_notes`. They are not written to `projects.description`. Creating a project by hand uses the description you type. The first time a description is saved on a project that has no baseline, one is created. Admin or ops can read and edit it on the project Overview, and can lock it. A locked baseline rejects text edits until it is unlocked.

`backfill_project_scope_baselines()` fills projects that have no row yet, from the proposal narrative or the description. There are no existing projects to fill right now. An admin or ops user can run it after this migration is applied.

## Note scan

Saving a project note calls `POST /api/ai` with `{ "action": "scan-note-scope", "project_id", "note_id" }`. The route checks the signed-in user and that the note is on that project. Every finished attempt is written to `scope_note_scans`, including in-scope, low confidence, invalid JSON, and no baseline. The same note is sent to Gemini again when its text hash changes, and also when the earlier attempt was `skipped_no_baseline` and the project now has baseline text. A user can start 20 scans in a rolling hour. `claim_scope_scan_attempt` counts and inserts that row in one transaction. The morning job does not use that counter. If Gemini is unset, the note is saved and no scan row is written, so a later run can try again.

A row is stored only when `in_scope` is `no` or `unclear` and `confidence` is at least 0.5. The unique key is `source_type` + `source_id`, so the same note is not flagged twice.

The morning shop briefing also scans notes created since the last briefing (or the last 24 hours if there has not been one), up to 20 notes, and adds open flags to the shop briefing as kind `scope_flag`.

## Review

On the Project Log, an open flag shows "Possible scope change: needs review", the quoted evidence, **Draft change order**, and **Dismiss**. Draft change order calls `draft_scope_change_order`, which inserts a draft and links the flag in one transaction. Calling it again returns the change order already linked. Every signed-in user is a team member, which is the same gate as creating a draft change order. `is_ops()` is only the office role. The button stays disabled while that call is in flight. Dismiss leaves the note in place. The team can change only the status and the review fields. Inserts of flags come from the server. `scope_note_scans` and `scope_scan_attempts` are server-only: they are granted to authenticated, row security is on, and they have no policy, so a signed-in user cannot touch them.

## Apply

Run `supabase/migrations/20261216020000_scope_baselines_and_flags.sql` after review, then merge. It is not applied from this change. None of these tables are granted to `anon`.

`GEMINI_API_KEY` is the same key the other AI actions use. No new service-role key.

## Revert

```sql
drop trigger if exists scope_flags_guard on public.scope_flags;
drop trigger if exists project_scope_baselines_guard on public.project_scope_baselines;
drop function if exists public.guard_scope_flag();
drop function if exists public.guard_project_scope_baseline();
drop function if exists public.backfill_project_scope_baselines();
drop function if exists public.draft_scope_change_order(uuid);
drop function if exists public.claim_scope_scan_attempt(uuid);
drop table if exists public.scope_scan_attempts;
drop table if exists public.scope_note_scans;
drop table if exists public.scope_flags;
drop table if exists public.project_scope_baselines;
```

Shop briefing rows with kind `scope_flag` stay until dismissed. Delete those by hand if a flag should disappear with this revert:

```sql
delete from public.shop_insights where kind = 'scope_flag';
```
