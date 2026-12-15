-- Scope baseline per project, and flags when a note may leave that baseline.
-- EXCEPTION: project_scope_baselines and scope_flags have no grant to anon.
-- The customer portal does not read either table.
-- No database scheduler and no extension. Note scans are called from the app
-- and from the existing Vercel morning job.

create table if not exists public.project_scope_baselines (
  id uuid primary key default gen_random_uuid(),
  project_id integer not null unique references public.projects (id) on delete cascade,
  source text not null,
  scope_text text not null default '',
  exclusions_text text not null default '',
  deliverables_text text not null default '',
  captured_at timestamptz not null default now(),
  captured_by uuid,
  locked boolean not null default false,
  constraint project_scope_baselines_source_check check (source in ('proposal', 'description', 'deal_notes', 'manual'))
);

create table if not exists public.scope_flags (
  id uuid primary key default gen_random_uuid(),
  project_id integer not null references public.projects (id) on delete cascade,
  source_type text not null,
  source_id text not null,
  verdict text not null,
  confidence numeric not null,
  evidence text,
  reason text,
  suggested_action text,
  status text not null default 'open',
  change_order_id uuid references public.project_change_orders (id) on delete set null,
  created_at timestamptz not null default now(),
  reviewed_by uuid,
  reviewed_at timestamptz,
  constraint scope_flags_source_check check (source_type in ('note', 'email')),
  constraint scope_flags_verdict_check check (verdict in ('no', 'unclear')),
  constraint scope_flags_confidence_check check (confidence >= 0 and confidence <= 1),
  constraint scope_flags_status_check check (status in ('open', 'reviewed', 'dismissed', 'co_drafted')),
  unique (source_type, source_id)
);

alter table public.project_scope_baselines enable row level security;
alter table public.scope_flags enable row level security;

drop policy if exists "Team reads scope baselines" on public.project_scope_baselines;
create policy "Team reads scope baselines"
  on public.project_scope_baselines for select to authenticated using (true);

drop policy if exists "Ops write scope baselines" on public.project_scope_baselines;
create policy "Ops write scope baselines"
  on public.project_scope_baselines for insert to authenticated
  with check (coalesce(public.is_ops(), false));

drop policy if exists "Ops update scope baselines" on public.project_scope_baselines;
create policy "Ops update scope baselines"
  on public.project_scope_baselines for update to authenticated
  using (coalesce(public.is_ops(), false))
  with check (coalesce(public.is_ops(), false));

drop policy if exists "Team reads scope flags" on public.scope_flags;
create policy "Team reads scope flags"
  on public.scope_flags for select to authenticated using (true);

drop policy if exists "Team reviews scope flags" on public.scope_flags;
create policy "Team reviews scope flags"
  on public.scope_flags for update to authenticated
  using (true)
  with check (status in ('reviewed', 'dismissed', 'co_drafted'));

revoke all on table public.project_scope_baselines from public, anon;
revoke all on table public.scope_flags from public, anon;
grant select, insert, update, delete on table public.project_scope_baselines to authenticated;
grant all on table public.project_scope_baselines to service_role;
grant select, insert, update, delete on table public.scope_flags to authenticated;
grant all on table public.scope_flags to service_role;

create or replace function public.guard_project_scope_baseline()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  claims jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  jwt_role text := coalesce(claims->>'role', '');
begin
  if jwt_role = 'service_role' then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if coalesce(public.is_ops(), false) is not true then
    raise exception 'Only admin or ops can edit the scope baseline';
  end if;
  if tg_op = 'UPDATE' and old.locked and new.locked then
    if new.scope_text is distinct from old.scope_text
       or new.exclusions_text is distinct from old.exclusions_text
       or new.deliverables_text is distinct from old.deliverables_text
       or new.source is distinct from old.source
       or new.project_id is distinct from old.project_id then
      raise exception 'Unlock the baseline before editing it';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists project_scope_baselines_guard on public.project_scope_baselines;
create trigger project_scope_baselines_guard
  before insert or update or delete on public.project_scope_baselines
  for each row execute function public.guard_project_scope_baseline();

create or replace function public.guard_scope_flag()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  claims jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  jwt_role text := coalesce(claims->>'role', '');
begin
  if jwt_role = 'service_role' then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if tg_op = 'INSERT' then
    raise exception 'Scope flags are written by the server';
  end if;
  if tg_op = 'DELETE' then
    raise exception 'Scope flags are removed by the server';
  end if;
  if old.status not in ('open', 'reviewed') or new.status not in ('reviewed', 'dismissed', 'co_drafted') then
    raise exception 'You can only review, dismiss, or draft from an open flag';
  end if;
  if (to_jsonb(new) - 'status' - 'reviewed_by' - 'reviewed_at' - 'change_order_id')
     is distinct from
     (to_jsonb(old) - 'status' - 'reviewed_by' - 'reviewed_at' - 'change_order_id') then
    raise exception 'Only the review fields can change';
  end if;
  return new;
end $$;

drop trigger if exists scope_flags_guard on public.scope_flags;
create trigger scope_flags_guard
  before insert or update or delete on public.scope_flags
  for each row execute function public.guard_scope_flag();

create or replace function public.backfill_project_scope_baselines()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  inserted integer := 0;
begin
  if coalesce(public.is_ops(), false) is not true then
    raise exception 'Only admin or ops can backfill scope baselines';
  end if;
  insert into public.project_scope_baselines (
    project_id, source, scope_text, exclusions_text, deliverables_text, captured_by
  )
  select
    p.id,
    case
      when p.proposal_id is not null and coalesce(pr.content_json #>> '{scope_finishes,narrative}', '') <> ''
        then 'proposal'
      else 'description'
    end,
    coalesce(
      nullif(pr.content_json #>> '{scope_finishes,narrative}', ''),
      p.description,
      ''
    ),
    case
      when jsonb_typeof(pr.content_json->'exclusions') = 'array'
        then coalesce((
          select string_agg(item, E'\n')
          from jsonb_array_elements_text(pr.content_json->'exclusions') as item
        ), '')
      else ''
    end,
    '',
    auth.uid()
  from public.projects p
  left join public.proposals_tw pr on pr.id = p.proposal_id
  where not exists (
    select 1 from public.project_scope_baselines b where b.project_id = p.id
  )
  and coalesce(
    nullif(pr.content_json #>> '{scope_finishes,narrative}', ''),
    nullif(btrim(coalesce(p.description, '')), '')
  ) is not null;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  return inserted;
end $$;

revoke all on function public.backfill_project_scope_baselines() from public, anon;
grant execute on function public.backfill_project_scope_baselines() to authenticated;

-- Server-only scan log. Authenticated grants match the usual table list, but
-- there is no policy, so a signed-in user cannot read or write these rows.
-- EXCEPTION: no grant to anon.
create table if not exists public.scope_note_scans (
  note_id text primary key,
  project_id integer not null references public.projects (id) on delete cascade,
  content_hash text not null,
  scanned_at timestamptz not null default now(),
  verdict text,
  confidence numeric,
  outcome text not null,
  constraint scope_note_scans_outcome_check check (outcome in ('ok', 'invalid_json', 'skipped_no_baseline')),
  constraint scope_note_scans_verdict_check check (verdict is null or verdict in ('yes', 'no', 'unclear')),
  constraint scope_note_scans_confidence_check check (confidence is null or (confidence >= 0 and confidence <= 1))
);

create table if not exists public.scope_scan_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  attempted_at timestamptz not null default now()
);

create index if not exists scope_scan_attempts_user_idx
  on public.scope_scan_attempts (user_id, attempted_at desc);

alter table public.scope_note_scans enable row level security;
alter table public.scope_scan_attempts enable row level security;

revoke all on table public.scope_note_scans from public, anon;
revoke all on table public.scope_scan_attempts from public, anon;
grant select, insert, update, delete on table public.scope_note_scans to authenticated;
grant all on table public.scope_note_scans to service_role;
grant select, insert, update, delete on table public.scope_scan_attempts to authenticated;
grant all on table public.scope_scan_attempts to service_role;

create or replace function public.draft_scope_change_order(p_flag_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  flag public.scope_flags%rowtype;
  new_id uuid;
begin
  -- Every signed-in user is a team member. Draft change orders use that same
  -- gate: project_change_orders is writable by authenticated, and
  -- guard_change_order_status keeps a non-admin insert at draft. There is no
  -- separate team-member helper; is_ops() is only the office role.
  if auth.uid() is null then
    raise exception 'Sign in required';
  end if;
  select * into flag from public.scope_flags where id = p_flag_id for update;
  if not found then
    raise exception 'Flag was not found';
  end if;
  if flag.change_order_id is not null then
    return flag.change_order_id;
  end if;
  if flag.status not in ('open', 'reviewed') then
    raise exception 'That flag is already closed';
  end if;
  insert into public.project_change_orders (project_id, description, reason, amount, cause, status)
  values (
    flag.project_id,
    'Possible scope change',
    coalesce(nullif(btrim(coalesce(flag.reason, '')), ''), nullif(btrim(coalesce(flag.suggested_action, '')), ''), 'A project note may be outside the baseline.'),
    0,
    'external',
    'draft'
  )
  returning id into new_id;
  update public.scope_flags
  set status = 'co_drafted',
      change_order_id = new_id,
      reviewed_by = auth.uid(),
      reviewed_at = now()
  where id = flag.id;
  return new_id;
end $$;

revoke all on function public.draft_scope_change_order(uuid) from public, anon;
grant execute on function public.draft_scope_change_order(uuid) to authenticated;

create or replace function public.claim_scope_scan_attempt(p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  recent_count integer;
begin
  if p_user_id is null then
    return false;
  end if;
  perform pg_advisory_xact_lock(hashtext('scope_scan_attempts'), hashtext(p_user_id::text));
  select count(*)::integer into recent_count
  from public.scope_scan_attempts
  where user_id = p_user_id
    and attempted_at >= now() - interval '1 hour';
  if recent_count >= 20 then
    return false;
  end if;
  insert into public.scope_scan_attempts (user_id) values (p_user_id);
  return true;
end $$;

revoke all on function public.claim_scope_scan_attempt(uuid) from public, anon;
revoke execute on function public.claim_scope_scan_attempt(uuid) from authenticated;
grant execute on function public.claim_scope_scan_attempt(uuid) to service_role;
