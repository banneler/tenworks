-- Per-person time entries. No outside accounting sync in this change.
-- qbo_time_activity_id and qbo_synced_at are reserved for a later sync.
--
-- EXCEPTION: time_entries has no grant to anon.
-- Authenticated and service_role receive select, insert, update, and delete.
-- Crew can insert and edit only their own open or submitted rows.
-- Approved rows are locked. Approve and reject go through review_time_entry.
-- A reviewer is admin/ops (is_ops) or a leader (shop_talent.is_leader linked
-- to auth.uid()), the same leader test time-extension reads use. Leaders
-- can approve these entries. Time-extension approval stays is_ops() only.
-- Approving adds the entry hours onto project_tasks.actual_hours once.
-- It does not replace hours already stored there.
-- No extension, no database scheduler.

do $$
declare
  talent_type text;
  task_type text;
  project_type text;
begin
  if to_regclass('public.time_entries') is not null then
    return;
  end if;
  select format_type(a.atttypid, a.atttypmod) into talent_type
  from pg_attribute a
  join pg_class c on c.oid = a.attrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'shop_talent' and a.attname = 'id' and not a.attisdropped;
  select format_type(a.atttypid, a.atttypmod) into task_type
  from pg_attribute a
  join pg_class c on c.oid = a.attrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'project_tasks' and a.attname = 'id' and not a.attisdropped;
  select format_type(a.atttypid, a.atttypmod) into project_type
  from pg_attribute a
  join pg_class c on c.oid = a.attrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'projects' and a.attname = 'id' and not a.attisdropped;
  if talent_type is null or task_type is null or project_type is null then
    raise exception 'time_entries was not created; a referenced id column is missing';
  end if;
  execute format($sql$
    create table public.time_entries (
      id uuid primary key default gen_random_uuid(),
      talent_id %1$s not null references public.shop_talent (id) on delete cascade,
      task_id %2$s not null references public.project_tasks (id) on delete cascade,
      project_id %3$s not null references public.projects (id) on delete cascade,
      work_date date not null,
      start_at timestamptz,
      end_at timestamptz,
      hours numeric,
      notes text,
      status text not null default 'open',
      approved_by uuid,
      approved_at timestamptz,
      created_by uuid not null default auth.uid(),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      qbo_time_activity_id text,
      qbo_synced_at timestamptz,
      constraint time_entries_status_check check (status in ('open', 'submitted', 'approved', 'rejected')),
      constraint time_entries_hours_check check (hours is null or (hours > 0 and hours <= 24)),
      constraint time_entries_span_check check (
        end_at is null or (start_at is not null and end_at >= start_at)
      )
    )
  $sql$, talent_type, task_type, project_type);
end $$;

create index if not exists time_entries_talent_day_idx
  on public.time_entries (talent_id, work_date desc);
create index if not exists time_entries_task_idx
  on public.time_entries (task_id);
create index if not exists time_entries_status_idx
  on public.time_entries (status, work_date desc);
create unique index if not exists time_entries_one_open_timer
  on public.time_entries (talent_id)
  where status = 'open' and start_at is not null and end_at is null;

alter table public.time_entries enable row level security;

create or replace function public.is_time_entry_reviewer()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.is_ops(), false)
    or exists (
      select 1
      from public.shop_talent leader
      where leader.auth_user_id = (select auth.uid())
        and leader.is_leader
    );
$$;

revoke all on function public.is_time_entry_reviewer() from public, anon;
grant execute on function public.is_time_entry_reviewer() to authenticated;

drop policy if exists "Read own or review time entries" on public.time_entries;
create policy "Read own or review time entries"
  on public.time_entries for select to authenticated
  using (
    talent_id = public.current_talent_id()
    or coalesce(public.is_time_entry_reviewer(), false)
  );

drop policy if exists "Insert own open time entry" on public.time_entries;
create policy "Insert own open time entry"
  on public.time_entries for insert to authenticated
  with check (
    talent_id = public.current_talent_id()
    and status = 'open'
    and created_by = (select auth.uid())
  );

drop policy if exists "Update own draft or review time entry" on public.time_entries;
create policy "Update own draft or review time entry"
  on public.time_entries for update to authenticated
  using (
    (talent_id = public.current_talent_id() and status in ('open', 'submitted'))
    or coalesce(public.is_time_entry_reviewer(), false)
  )
  with check (
    (
      talent_id = public.current_talent_id()
      and status in ('open', 'submitted')
      and not coalesce(public.is_time_entry_reviewer(), false)
    )
    or (
      coalesce(public.is_time_entry_reviewer(), false)
      and status in ('open', 'submitted', 'approved', 'rejected')
    )
  );

drop policy if exists "Delete own open time entry" on public.time_entries;
create policy "Delete own open time entry"
  on public.time_entries for delete to authenticated
  using (
    status = 'open'
    and (
      talent_id = public.current_talent_id()
      or coalesce(public.is_ops(), false)
    )
  );

revoke all on table public.time_entries from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.time_entries to authenticated;
grant select, insert, update, delete on table public.time_entries to service_role;

create or replace function public.guard_time_entry()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  reviewer boolean := coalesce(public.is_time_entry_reviewer(), false);
  reviewing boolean := current_setting('tenworks.time_entry_review', true) = '1';
  task_project public.projects.id%type;
  claims jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  jwt_role text := coalesce(claims->>'role', '');
begin
  if jwt_role = 'service_role' then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.status <> 'open' then
      raise exception 'Only an open entry can be deleted';
    end if;
    if not coalesce(public.is_ops(), false) and old.talent_id is distinct from public.current_talent_id() then
      raise exception 'You can only delete your own open entry';
    end if;
    return old;
  end if;

  if new.start_at is not null and new.end_at is not null then
    if new.end_at < new.start_at then
      raise exception 'The end is before the start';
    end if;
    new.hours := round((extract(epoch from (new.end_at - new.start_at)) / 3600.0)::numeric, 2);
  end if;
  if new.hours is not null and (new.hours <= 0 or new.hours > 24) then
    raise exception 'Enter 24 hours or less';
  end if;
  if new.status in ('submitted', 'approved') and (new.hours is null or new.hours <= 0) then
    raise exception 'Enter hours before submitting';
  end if;
  if new.start_at is not null and new.end_at is null and new.status <> 'open' then
    raise exception 'Stop the timer before submitting';
  end if;

  select t.project_id into task_project
  from public.project_tasks t
  where t.id = new.task_id;
  if task_project is null then
    raise exception 'That task was not found';
  end if;
  new.project_id := task_project;
  new.qbo_time_activity_id := null;
  new.qbo_synced_at := null;
  new.updated_at := now();

  if tg_op = 'INSERT' then
    if public.current_talent_id() is null then
      raise exception 'This login is not linked to a crew member';
    end if;
    new.talent_id := public.current_talent_id();
    new.status := 'open';
    new.created_by := auth.uid();
    new.approved_by := null;
    new.approved_at := null;
    return new;
  end if;

  if reviewing then
    if not reviewer then
      raise exception 'Only admin, ops, or a leader can review time';
    end if;
    if old.status <> 'submitted' or new.status not in ('approved', 'rejected') then
      raise exception 'Review a submitted entry';
    end if;
    if new.talent_id is distinct from old.talent_id
       or new.task_id is distinct from old.task_id
       or new.work_date is distinct from old.work_date
       or new.hours is distinct from old.hours
       or new.created_by is distinct from old.created_by then
      raise exception 'A review can change only the decision';
    end if;
    return new;
  end if;

  if old.status = 'approved' or new.status in ('approved', 'rejected') then
    raise exception 'Approved time is locked';
  end if;
  if reviewer and old.talent_id is distinct from public.current_talent_id() then
    raise exception 'Review time through review';
  end if;
  if old.talent_id is distinct from public.current_talent_id() then
    raise exception 'You can only edit your own time';
  end if;
  if old.status not in ('open', 'submitted') or new.status not in ('open', 'submitted') then
    raise exception 'You can only edit open or submitted time';
  end if;
  if new.talent_id is distinct from old.talent_id
     or new.task_id is distinct from old.task_id
     or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at
     or new.approved_by is not null
     or new.approved_at is not null then
    raise exception 'You can edit the hours, the time, the day, and the note';
  end if;
  return new;
end $$;

drop trigger if exists time_entries_guard on public.time_entries;
create trigger time_entries_guard
  before insert or update or delete on public.time_entries
  for each row execute function public.guard_time_entry();

revoke all on function public.guard_time_entry() from public, anon, authenticated;

create or replace function public.review_time_entry(p_entry_id uuid, p_decision text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  rec public.time_entries%rowtype;
begin
  if coalesce(public.is_time_entry_reviewer(), false) is not true then
    raise exception 'Only admin, ops, or a leader can review time';
  end if;
  if p_decision not in ('approve', 'reject') then
    raise exception 'Choose approve or reject';
  end if;
  select * into rec from public.time_entries where id = p_entry_id for update;
  if rec.id is null then
    raise exception 'Time entry was not found';
  end if;
  if rec.status <> 'submitted' then
    raise exception 'That entry is not submitted';
  end if;
  if rec.hours is null or rec.hours <= 0 then
    raise exception 'Enter hours before submitting';
  end if;

  perform set_config('tenworks.time_entry_review', '1', true);
  update public.time_entries
  set status = case when p_decision = 'approve' then 'approved' else 'rejected' end,
      approved_by = auth.uid(),
      approved_at = now()
  where id = rec.id
  returning * into rec;

  if p_decision = 'approve' then
    update public.project_tasks
    set actual_hours = coalesce(actual_hours, 0) + rec.hours
    where id = rec.task_id;
  end if;

  return jsonb_build_object('id', rec.id, 'status', rec.status, 'hours', rec.hours);
end $$;

revoke all on function public.review_time_entry(uuid, text) from public, anon;
grant execute on function public.review_time_entry(uuid, text) to authenticated;
