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
  constraint project_scope_baselines_source_check check (source in ('proposal', 'description', 'manual'))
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
