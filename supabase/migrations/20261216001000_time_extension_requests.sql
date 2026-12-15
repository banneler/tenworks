-- Phase 2: link crew logins to a leader flag, and let the floor ask for more time.
-- No anonymous access. The customer portal does not read these tables.
-- Apply after 20261215235500_change_order_row_lock.sql. Do not add pg_net or pg_cron.

alter table public.shop_talent
  add column if not exists is_leader boolean not null default false;

create unique index if not exists shop_talent_auth_user_id_key
  on public.shop_talent (auth_user_id)
  where auth_user_id is not null;

create or replace function public.guard_shop_talent_link()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(public.is_admin(), false) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if coalesce(new.is_leader, false) then
      new.is_leader := false;
    end if;
    if new.auth_user_id is not null then
      raise exception 'Only an admin can link a crew login';
    end if;
    return new;
  end if;
  if new.is_leader is distinct from old.is_leader then
    raise exception 'Only an admin can change the leader flag';
  end if;
  if new.auth_user_id is distinct from old.auth_user_id then
    raise exception 'Only an admin can link a crew login';
  end if;
  return new;
end $$;

drop trigger if exists shop_talent_guard_link on public.shop_talent;
create trigger shop_talent_guard_link
  before insert or update on public.shop_talent
  for each row execute function public.guard_shop_talent_link();

create or replace function public.current_talent_id()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select id from public.shop_talent where auth_user_id = (select auth.uid()) limit 1;
$$;

revoke all on function public.current_talent_id() from public, anon;
grant execute on function public.current_talent_id() to authenticated;

create or replace function public.admin_link_crew_by_email(p_talent_id integer, p_email text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  login_id uuid;
begin
  if coalesce(public.is_admin(), false) is not true then
    raise exception 'Only an admin can link a crew login';
  end if;
  if p_email is null or length(btrim(p_email)) < 3 then
    raise exception 'Enter an email';
  end if;
  select u.id into login_id
  from auth.users u
  where lower(u.email) = lower(btrim(p_email));
  if login_id is null then
    raise exception 'No login with that email';
  end if;
  update public.shop_talent
  set auth_user_id = login_id
  where id = p_talent_id;
  if not found then
    raise exception 'Crew member was not found';
  end if;
  return login_id;
end $$;

revoke all on function public.admin_link_crew_by_email(integer, text) from public, anon;
grant execute on function public.admin_link_crew_by_email(integer, text) to authenticated;

do $$
declare
  assignment_type text;
  task_type text;
  project_type text;
  talent_type text;
begin
  if to_regclass('public.time_extension_requests') is not null then
    return;
  end if;
  select format_type(a.atttypid, a.atttypmod) into assignment_type
  from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'task_assignments' and a.attname = 'id' and not a.attisdropped;
  select format_type(a.atttypid, a.atttypmod) into task_type
  from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'project_tasks' and a.attname = 'id' and not a.attisdropped;
  select format_type(a.atttypid, a.atttypmod) into project_type
  from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'projects' and a.attname = 'id' and not a.attisdropped;
  select format_type(a.atttypid, a.atttypmod) into talent_type
  from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'shop_talent' and a.attname = 'id' and not a.attisdropped;
  if assignment_type is null or task_type is null or project_type is null or talent_type is null then
    raise exception 'time_extension_requests was not created; a referenced id column is missing';
  end if;
  execute format($sql$
    create table public.time_extension_requests (
      id uuid primary key default gen_random_uuid(),
      assignment_id %1$s not null references public.task_assignments (id) on delete cascade,
      task_id %2$s references public.project_tasks (id) on delete set null,
      project_id %3$s references public.projects (id) on delete set null,
      talent_id %4$s not null references public.shop_talent (id) on delete cascade,
      requested_by uuid not null default auth.uid(),
      assigned_hours numeric,
      hours_logged_so_far numeric,
      requested_hours numeric not null,
      reason text,
      reason_category text not null,
      status text not null default 'pending',
      reviewed_by uuid,
      reviewed_at timestamptz,
      review_note text,
      approved_hours numeric,
      cause text,
      change_order_id uuid references public.project_change_orders (id) on delete set null,
      created_at timestamptz not null default now(),
      constraint time_extension_requests_hours_check check (requested_hours > 0),
      constraint time_extension_requests_status_check check (status in ('pending', 'approved', 'denied', 'cancelled')),
      constraint time_extension_requests_category_check check (reason_category in ('ran_long', 'material_issue', 'rework', 'client_change', 'site_condition', 'other')),
      constraint time_extension_requests_cause_check check (cause is null or cause in ('internal', 'external'))
    )
  $sql$, assignment_type, task_type, project_type, talent_type);
end $$;

create index if not exists time_extension_requests_status_idx
  on public.time_extension_requests (status, created_at desc);
create index if not exists time_extension_requests_talent_idx
  on public.time_extension_requests (talent_id, created_at desc);

alter table public.time_extension_requests enable row level security;

drop policy if exists "Crew insert own time request" on public.time_extension_requests;
create policy "Crew insert own time request"
  on public.time_extension_requests
  for insert
  to authenticated
  with check (
    status = 'pending'
    and (
      coalesce(public.is_ops(), false)
      or (
        talent_id = public.current_talent_id()
        and requested_by = (select auth.uid())
      )
    )
  );

drop policy if exists "Read own or ops time requests" on public.time_extension_requests;
create policy "Read own or ops time requests"
  on public.time_extension_requests
  for select
  to authenticated
  using (
    talent_id = public.current_talent_id()
    or coalesce(public.is_ops(), false)
    or exists (
      select 1 from public.shop_talent leader
      where leader.auth_user_id = (select auth.uid())
        and leader.is_leader
    )
  );

drop policy if exists "Update own pending or ops time requests" on public.time_extension_requests;
create policy "Update own pending or ops time requests"
  on public.time_extension_requests
  for update
  to authenticated
  using (
    coalesce(public.is_ops(), false)
    or (talent_id = public.current_talent_id() and status = 'pending')
  )
  with check (
    coalesce(public.is_ops(), false)
    or (talent_id = public.current_talent_id() and status = 'cancelled')
  );

drop policy if exists "Ops delete time requests" on public.time_extension_requests;
create policy "Ops delete time requests"
  on public.time_extension_requests
  for delete
  to authenticated
  using (coalesce(public.is_ops(), false));

-- EXCEPTION: no grant to anon. Crew time requests stay off the public portal.
revoke all on table public.time_extension_requests from public, anon;
grant select, insert, update, delete on table public.time_extension_requests to authenticated;
grant all on table public.time_extension_requests to service_role;

create or replace function public.guard_time_extension_request()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  ops boolean := coalesce(public.is_ops(), false);
  reviewing boolean := current_setting('tenworks.time_review', true) = '1';
  assignment record;
begin
  if tg_op = 'INSERT' then
    select a.task_id, a.talent_id, a.hours, t.project_id, t.estimated_hours
      into assignment
    from public.task_assignments a
    left join public.project_tasks t on t.id = a.task_id
    where a.id = new.assignment_id;
    if not found or assignment.talent_id is null then
      raise exception 'That assignment was not found';
    end if;
    if not ops and assignment.talent_id is distinct from public.current_talent_id() then
      raise exception 'You can only request time for your own assignment';
    end if;
    new.talent_id := assignment.talent_id;
    new.task_id := assignment.task_id;
    new.project_id := assignment.project_id;
    new.assigned_hours := coalesce(assignment.hours, assignment.estimated_hours);
    if new.requested_by is null or not ops then
      new.requested_by := auth.uid();
    end if;
    new.status := 'pending';
    new.reviewed_by := null;
    new.reviewed_at := null;
    new.review_note := null;
    new.approved_hours := null;
    new.cause := null;
    new.change_order_id := null;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if reviewing then
      if not ops then
        raise exception 'Only admin or ops can review a time request';
      end if;
      return new;
    end if;
    if new.status is distinct from old.status and new.status in ('approved', 'denied') then
      raise exception 'Approve and deny go through review';
    end if;
    if ops then
      return new;
    end if;
    if old.talent_id is distinct from public.current_talent_id() then
      raise exception 'You can only change your own request';
    end if;
    if not (old.status = 'pending' and new.status = 'cancelled') then
      raise exception 'You can only cancel your own pending request';
    end if;
    if (to_jsonb(new) - 'status') is distinct from (to_jsonb(old) - 'status') then
      raise exception 'A cancel can change only the status';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists time_extension_requests_guard on public.time_extension_requests;
create trigger time_extension_requests_guard
  before insert or update on public.time_extension_requests
  for each row execute function public.guard_time_extension_request();

create or replace function public.review_time_extension(
  p_request_id uuid,
  p_decision text,
  p_note text default null,
  p_cause text default null,
  p_approved_hours numeric default null,
  p_create_change_order boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  rec public.time_extension_requests%rowtype;
  assignment record;
  task_end date;
  approved numeric;
  extra_days integer;
  new_end date;
  co_id uuid;
begin
  if coalesce(public.is_ops(), false) is not true then
    raise exception 'Only admin or ops can review a time request';
  end if;
  if p_decision not in ('approve', 'deny') then
    raise exception 'Choose approve or deny';
  end if;

  perform set_config('tenworks.time_review', '1', true);

  select * into rec from public.time_extension_requests where id = p_request_id for update;
  if rec.id is null then
    raise exception 'Request was not found';
  end if;
  if rec.status <> 'pending' then
    raise exception 'That request is no longer pending';
  end if;

  if p_decision = 'deny' then
    update public.time_extension_requests
    set status = 'denied',
        reviewed_by = auth.uid(),
        reviewed_at = now(),
        review_note = nullif(btrim(coalesce(p_note, '')), '')
    where id = rec.id;
    return jsonb_build_object('status', 'denied', 'requested_by', rec.requested_by);
  end if;

  if p_cause not in ('internal', 'external') then
    raise exception 'Choose internal or external';
  end if;
  approved := coalesce(p_approved_hours, rec.requested_hours);
  if approved is null or approved <= 0 then
    raise exception 'Approved hours must be greater than zero';
  end if;

  update public.task_assignments
  set hours = coalesce(hours, 0) + approved
  where id = rec.assignment_id;

  if p_cause = 'external' and coalesce(p_create_change_order, false) and rec.project_id is not null then
    extra_days := ceil(approved / 8.0)::integer;
    insert into public.project_change_orders (project_id, description, reason, amount, schedule_impact_days, cause, status)
    values (
      rec.project_id,
      'More time requested',
      coalesce(rec.reason, 'More time'),
      0,
      extra_days,
      'external',
      'draft'
    )
    returning id into co_id;
  end if;

  select a.assigned_date, t.end_date
    into assignment
  from public.task_assignments a
  left join public.project_tasks t on t.id = a.task_id
  where a.id = rec.assignment_id;

  if found then
  task_end := assignment.end_date;
  if rec.project_id is not null and task_end is not null and assignment.assigned_date is not null and assignment.assigned_date >= task_end then
    extra_days := greatest(1, ceil(approved / 8.0)::integer);
    new_end := task_end + extra_days;
    insert into public.project_date_changes (
      project_id, project_task_id, field_changed, old_value, new_value, cause, reason, change_order_id
    ) values (
      rec.project_id,
      rec.task_id,
      'end_date',
      task_end::text,
      new_end::text,
      p_cause,
      coalesce(rec.reason, 'More time approved'),
      co_id
    );
  end if;
  end if;

  update public.time_extension_requests
  set status = 'approved',
      reviewed_by = auth.uid(),
      reviewed_at = now(),
      review_note = nullif(btrim(coalesce(p_note, '')), ''),
      approved_hours = approved,
      cause = p_cause,
      change_order_id = co_id
  where id = rec.id;

  return jsonb_build_object(
    'status', 'approved',
    'requested_by', rec.requested_by,
    'approved_hours', approved,
    'change_order_id', co_id
  );
end $$;

revoke all on function public.review_time_extension(uuid, text, text, text, numeric, boolean) from public, anon;
grant execute on function public.review_time_extension(uuid, text, text, text, numeric, boolean) to authenticated;

-- Web push subscriptions. A person can read and write only their own row.
-- No anonymous access. The API uses the service role to fan a notice out.
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid(),
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now(),
  unique (user_id, endpoint)
);

alter table public.push_subscriptions enable row level security;

drop policy if exists "Own push subscription" on public.push_subscriptions;
create policy "Own push subscription"
  on public.push_subscriptions
  for all
  to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

revoke all on table public.push_subscriptions from public, anon;
grant select, insert, update, delete on table public.push_subscriptions to authenticated;
grant all on table public.push_subscriptions to service_role;
