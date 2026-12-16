-- QuickBooks time sync. No Intuit call is made from the database.
--
-- EXCEPTION: qbo_connections, qbo_settings, qbo_talent_links, qbo_project_links,
-- and qbo_sync_runs have no grant to anon.
-- qbo_connections holds OAuth tokens and has no grant to authenticated either.
-- Only service_role can read or write it.
-- The other four are admin data. Authenticated can use them, and row security
-- limits that to is_admin(). Sync runs are inserted by the server.
-- No database scheduler and no extension. The weekly batch is a Vercel cron.

-- service_role may set the QuickBooks ids. A signed-in user cannot.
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
  if tg_op = 'UPDATE' then
    new.qbo_time_activity_id := old.qbo_time_activity_id;
    new.qbo_synced_at := old.qbo_synced_at;
  else
    new.qbo_time_activity_id := null;
    new.qbo_synced_at := null;
  end if;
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

revoke all on function public.guard_time_entry() from public, anon, authenticated;

create table if not exists public.qbo_connections (
  id uuid primary key default gen_random_uuid(),
  realm_id text not null unique,
  access_token text not null,
  refresh_token text not null,
  access_expires_at timestamptz,
  refresh_expires_at timestamptz,
  env text not null,
  connected_by uuid,
  connected_at timestamptz not null default now(),
  constraint qbo_connections_env_check check (env in ('sandbox', 'production'))
);

create table if not exists public.qbo_settings (
  id integer primary key default 1 check (id = 1),
  payroll_target text not null default 'employee',
  billable boolean not null default false,
  job_mapping text not null default 'customer_only',
  updated_by uuid,
  updated_at timestamptz not null default now(),
  constraint qbo_settings_payroll_check check (payroll_target in ('employee', 'vendor')),
  constraint qbo_settings_job_check check (job_mapping in ('qbo_projects', 'customer_job', 'customer_only'))
);

insert into public.qbo_settings (id, payroll_target, billable, job_mapping)
values (1, 'employee', false, 'customer_only')
on conflict (id) do nothing;

do $$
declare
  talent_type text;
  project_type text;
begin
  if to_regclass('public.qbo_talent_links') is null then
    select format_type(a.atttypid, a.atttypmod) into talent_type
    from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'shop_talent' and a.attname = 'id' and not a.attisdropped;
    if talent_type is null then
      raise exception 'qbo_talent_links was not created; shop_talent.id is missing';
    end if;
    execute format($sql$
      create table public.qbo_talent_links (
        talent_id %1$s primary key references public.shop_talent (id) on delete cascade,
        qbo_id text not null,
        qbo_kind text not null,
        display_name text,
        constraint qbo_talent_links_kind_check check (qbo_kind in ('employee', 'vendor'))
      )
    $sql$, talent_type);
  end if;
  if to_regclass('public.qbo_project_links') is null then
    select format_type(a.atttypid, a.atttypmod) into project_type
    from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'projects' and a.attname = 'id' and not a.attisdropped;
    if project_type is null then
      raise exception 'qbo_project_links was not created; projects.id is missing';
    end if;
    execute format($sql$
      create table public.qbo_project_links (
        project_id %1$s primary key references public.projects (id) on delete cascade,
        qbo_id text not null,
        display_name text
      )
    $sql$, project_type);
  end if;
end $$;

create table if not exists public.qbo_sync_runs (
  id uuid primary key default gen_random_uuid(),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  source text not null,
  started_by uuid,
  status text not null,
  synced_count integer not null default 0,
  skipped_count integer not null default 0,
  error_count integer not null default 0,
  results jsonb not null default '[]'::jsonb,
  constraint qbo_sync_runs_source_check check (source in ('cron', 'manual')),
  constraint qbo_sync_runs_status_check check (status in ('ok', 'error'))
);

alter table public.qbo_connections enable row level security;
alter table public.qbo_settings enable row level security;
alter table public.qbo_talent_links enable row level security;
alter table public.qbo_project_links enable row level security;
alter table public.qbo_sync_runs enable row level security;

drop policy if exists "Admin reads qbo settings" on public.qbo_settings;
create policy "Admin reads qbo settings" on public.qbo_settings
  for select to authenticated using (coalesce(public.is_admin(), false));
drop policy if exists "Admin writes qbo settings" on public.qbo_settings;
create policy "Admin writes qbo settings" on public.qbo_settings
  for update to authenticated
  using (coalesce(public.is_admin(), false))
  with check (coalesce(public.is_admin(), false));

drop policy if exists "Admin reads talent links" on public.qbo_talent_links;
create policy "Admin reads talent links" on public.qbo_talent_links
  for select to authenticated using (coalesce(public.is_admin(), false));
drop policy if exists "Admin writes talent links" on public.qbo_talent_links;
create policy "Admin writes talent links" on public.qbo_talent_links
  for all to authenticated
  using (coalesce(public.is_admin(), false))
  with check (coalesce(public.is_admin(), false));

drop policy if exists "Admin reads project links" on public.qbo_project_links;
create policy "Admin reads project links" on public.qbo_project_links
  for select to authenticated using (coalesce(public.is_admin(), false));
drop policy if exists "Admin writes project links" on public.qbo_project_links;
create policy "Admin writes project links" on public.qbo_project_links
  for all to authenticated
  using (coalesce(public.is_admin(), false))
  with check (coalesce(public.is_admin(), false));

drop policy if exists "Admin reads qbo sync runs" on public.qbo_sync_runs;
create policy "Admin reads qbo sync runs" on public.qbo_sync_runs
  for select to authenticated using (coalesce(public.is_admin(), false));

revoke all on table public.qbo_connections from public, anon, authenticated;
grant select, insert, update, delete on table public.qbo_connections to service_role;

revoke all on table public.qbo_settings from public, anon, authenticated;
grant select, insert, update, delete on table public.qbo_settings to authenticated;
grant select, insert, update, delete on table public.qbo_settings to service_role;

revoke all on table public.qbo_talent_links from public, anon, authenticated;
grant select, insert, update, delete on table public.qbo_talent_links to authenticated;
grant select, insert, update, delete on table public.qbo_talent_links to service_role;

revoke all on table public.qbo_project_links from public, anon, authenticated;
grant select, insert, update, delete on table public.qbo_project_links to authenticated;
grant select, insert, update, delete on table public.qbo_project_links to service_role;

revoke all on table public.qbo_sync_runs from public, anon, authenticated;
grant select, insert, update, delete on table public.qbo_sync_runs to authenticated;
grant select, insert, update, delete on table public.qbo_sync_runs to service_role;
