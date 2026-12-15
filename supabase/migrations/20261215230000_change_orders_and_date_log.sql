-- Phase 1: project date-change log, change-order workflow, portal sign-off,
-- OneDrive folder link, and a project manager on shop_talent.
-- Apply this file before the app that reads the new columns is deployed.
-- Do not grant anon select on project_change_orders or project_date_changes.
-- The customer portal reads and signs change orders only through the
-- SECURITY DEFINER functions below, which check the project or portal token.

alter table public.projects
  add column if not exists onedrive_url text,
  add column if not exists project_manager_talent_id integer references public.shop_talent(id) on delete set null;

create index if not exists projects_project_manager_talent_id_idx
  on public.projects (project_manager_talent_id);

alter table public.project_change_orders
  add column if not exists co_number text,
  add column if not exists reason text,
  add column if not exists schedule_impact_days integer,
  add column if not exists cause text,
  add column if not exists approved_by uuid,
  add column if not exists client_signed_name text,
  add column if not exists client_signed_at timestamptz;

alter table public.project_change_orders
  drop constraint if exists project_change_orders_cause_check;

alter table public.project_change_orders
  add constraint project_change_orders_cause_check
  check (cause is null or cause in ('internal', 'external'));

-- Keep the old 'pending' value so rows written before this migration still load.
-- New drafts use 'draft'. Only approved and client_approved change the contract total.
do $$
declare
  r record;
begin
  for r in
    select conname
    from pg_constraint
    where conrelid = 'public.project_change_orders'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%status%'
  loop
    execute format('alter table public.project_change_orders drop constraint %I', r.conname);
  end loop;
end $$;

alter table public.project_change_orders
  add constraint project_change_orders_status_check
  check (status in (
    'draft',
    'pending',
    'pending_approval',
    'approved',
    'sent_to_client',
    'client_approved',
    'client_rejected'
  ));

alter table public.project_change_orders
  alter column status set default 'draft';

with numbered as (
  select id,
         row_number() over (partition by project_id order by created_at, id) as n
  from public.project_change_orders
  where co_number is null or btrim(co_number) = ''
)
update public.project_change_orders as co
set co_number = 'CO-' || lpad(numbered.n::text, 3, '0')
from numbered
where co.id = numbered.id;

create unique index if not exists project_change_orders_project_number_uidx
  on public.project_change_orders (project_id, co_number);

create or replace function public.assign_change_order_number()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  next_n integer;
begin
  if new.co_number is null or btrim(new.co_number) = '' then
    select coalesce(max((substring(co_number from '([0-9]+)$'))::integer), 0) + 1
      into next_n
      from public.project_change_orders
      where project_id = new.project_id;
    new.co_number := 'CO-' || lpad(next_n::text, 3, '0');
  end if;
  if new.status is null or btrim(new.status) = '' then
    new.status := 'draft';
  end if;
  return new;
end $$;

drop trigger if exists project_change_orders_assign_number on public.project_change_orders;
create trigger project_change_orders_assign_number
  before insert on public.project_change_orders
  for each row execute function public.assign_change_order_number();

create or replace function public.guard_change_order_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and new.status is distinct from old.status then
    if old.status = 'pending_approval' and new.status = 'approved' then
      if coalesce(public.is_admin(), false) is not true then
        raise exception 'Only an admin can approve a change order';
      end if;
      new.approved_by := auth.uid();
      if new.approved_at is null then
        new.approved_at := now();
      end if;
    elsif new.status in ('client_approved', 'client_rejected') then
      if current_setting('tenworks.portal_sign', true) is distinct from '1' then
        raise exception 'Client sign-off is only accepted from the customer portal';
      end if;
      if old.status is distinct from 'sent_to_client' then
        raise exception 'This change order is not waiting for the client';
      end if;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists project_change_orders_guard_status on public.project_change_orders;
create trigger project_change_orders_guard_status
  before update on public.project_change_orders
  for each row execute function public.guard_change_order_status();

create table if not exists public.project_date_changes (
  id uuid primary key default gen_random_uuid(),
  project_id integer not null references public.projects(id) on delete cascade,
  project_task_id integer references public.project_tasks(id) on delete set null,
  field_changed text not null,
  old_value text,
  new_value text,
  cause text,
  reason text,
  changed_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  change_order_id uuid references public.project_change_orders(id) on delete set null,
  constraint project_date_changes_cause_check check (cause is null or cause in ('internal', 'external')),
  constraint project_date_changes_field_check check (field_changed in ('start_date', 'end_date', 'due_date'))
);

create index if not exists project_date_changes_project_id_idx
  on public.project_date_changes (project_id, created_at desc);

alter table public.project_date_changes enable row level security;

drop policy if exists "Authenticated full access" on public.project_date_changes;
create policy "Authenticated full access"
  on public.project_date_changes
  for all
  to authenticated
  using (true)
  with check (true);

revoke all on table public.project_date_changes from public, anon;
grant select, insert, update, delete on table public.project_date_changes to authenticated;
grant all on table public.project_date_changes to service_role;

revoke all on table public.project_change_orders from public, anon;
grant select, insert, update, delete on table public.project_change_orders to authenticated;
grant all on table public.project_change_orders to service_role;

-- Resolve a customer token to one project. A project status token wins.
-- A contact portal token must also name a project that contact is on.
create or replace function public.portal_project_for_token(p_token uuid, p_project_id integer)
returns integer
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  found_id integer;
begin
  if p_token is null then
    return null;
  end if;

  select p.id into found_id
  from public.projects p
  where p.status_token = p_token
    and p.status_token is not null;

  if found_id is not null then
    if p_project_id is not null and p_project_id <> found_id then
      return null;
    end if;
    return found_id;
  end if;

  if p_project_id is null then
    return null;
  end if;

  select p.id into found_id
  from public.projects p
  join public.project_contacts pc on pc.project_id = p.id
  join public.contacts c on c.id = pc.contact_id
  where p.id = p_project_id
    and c.status_token = p_token
    and c.status_token is not null;

  return found_id;
end $$;

revoke all on function public.portal_project_for_token(uuid, integer) from public, anon, authenticated;

create or replace function public.portal_list_change_orders(p_token uuid, p_project_id integer default null)
returns table (
  id uuid,
  co_number text,
  description text,
  reason text,
  amount numeric,
  schedule_impact_days integer,
  cause text,
  status text,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  found_id integer;
begin
  found_id := public.portal_project_for_token(p_token, p_project_id);
  if found_id is null then
    return;
  end if;

  return query
  select co.id, co.co_number, co.description, co.reason, co.amount,
         co.schedule_impact_days, co.cause, co.status, co.created_at
  from public.project_change_orders co
  where co.project_id = found_id
    and co.status = 'sent_to_client'
  order by co.created_at;
end $$;

create or replace function public.portal_sign_change_order(
  p_token uuid,
  p_project_id integer,
  p_change_order_id uuid,
  p_decision text,
  p_signed_name text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  found_id integer;
  next_status text;
  updated_status text;
begin
  if p_decision not in ('approve', 'decline') then
    raise exception 'Choose approve or decline';
  end if;
  if p_signed_name is null or length(btrim(p_signed_name)) < 2 then
    raise exception 'Type your name to sign';
  end if;

  found_id := public.portal_project_for_token(p_token, p_project_id);
  if found_id is null then
    raise exception 'This link cannot open that project';
  end if;

  next_status := case when p_decision = 'approve' then 'client_approved' else 'client_rejected' end;

  perform set_config('tenworks.portal_sign', '1', true);

  update public.project_change_orders
  set status = next_status,
      client_signed_name = btrim(p_signed_name),
      client_signed_at = now()
  where id = p_change_order_id
    and project_id = found_id
    and status = 'sent_to_client'
  returning status into updated_status;

  if updated_status is null then
    raise exception 'This change order is not waiting for a signature';
  end if;

  return updated_status;
end $$;

revoke all on function public.portal_list_change_orders(uuid, integer) from public;
revoke all on function public.portal_sign_change_order(uuid, integer, uuid, text, text) from public;
grant execute on function public.portal_list_change_orders(uuid, integer) to anon, authenticated;
grant execute on function public.portal_sign_change_order(uuid, integer, uuid, text, text) to anon, authenticated;

-- Customer status payload. Prefer the project manager on the project,
-- and fall back to the old project-contact lookup when that field is empty.
drop function if exists public.get_project_status(uuid);

create function public.get_project_status(p_token uuid)
returns table (
  project_name text,
  project_status text,
  target_date date,
  start_date date,
  client_summary text,
  contact_name text,
  contact_email text,
  contact_phone text,
  next_milestone_name text,
  next_milestone_date date,
  payment_url text,
  project_id integer
)
language sql
security definer
set search_path = public
as $$
  select
    p.name::text,
    p.status::text,
    p.end_date,
    p.start_date,
    p.client_summary,
    case
      when p.project_manager_talent_id is not null then mgr.name
      else trim(c.first_name || ' ' || coalesce(c.last_name, ''))::text
    end,
    case
      when p.project_manager_talent_id is not null then mgr.email
      else c.email::text
    end,
    case
      when p.project_manager_talent_id is not null then mgr.phone
      else c.phone::text
    end,
    nm.task_name,
    nm.task_end_date,
    p.payment_url,
    p.id
  from public.projects p
  left join public.shop_talent mgr on mgr.id = p.project_manager_talent_id
  left join lateral (
    select c2.first_name, c2.last_name, c2.email, c2.phone
    from public.project_contacts pc
    join public.contacts c2 on c2.id = pc.contact_id
    where pc.project_id = p.id
      and (pc.role ilike '%pm%' or pc.role ilike '%project manager%' or pc.role ilike '%manager%' or pc.role ilike '%internal%' or pc.role ilike '%tenworks%')
      and (pc.role not ilike '%client%' and pc.role not ilike '%customer%' and (pc.role is null or pc.role not ilike '%billing%'))
    order by case when pc.role ilike '%pm%' or pc.role ilike '%project manager%' then 0 else 1 end
    limit 1
  ) c on true
  left join lateral (
    select pt.name as task_name, pt.end_date as task_end_date
    from public.project_tasks pt
    where pt.project_id = p.id and (pt.status is null or pt.status is distinct from 'Completed')
    order by pt.start_date asc nulls last
    limit 1
  ) nm on true
  where p.status_token = p_token and p.status_token is not null;
$$;

drop function if exists public.get_project_status_by_portal(uuid, bigint);

create function public.get_project_status_by_portal(p_portal_token uuid, p_project_id bigint)
returns table (
  project_name text,
  project_status text,
  target_date date,
  start_date date,
  client_summary text,
  contact_name text,
  contact_email text,
  contact_phone text,
  next_milestone_name text,
  next_milestone_date date,
  payment_url text,
  project_id integer
)
language sql
security definer
set search_path = public
as $$
  select
    p.name::text,
    p.status::text,
    p.end_date,
    p.start_date,
    p.client_summary,
    case
      when p.project_manager_talent_id is not null then mgr.name
      else trim(pm.first_name || ' ' || coalesce(pm.last_name, ''))::text
    end,
    case
      when p.project_manager_talent_id is not null then mgr.email
      else pm.email::text
    end,
    case
      when p.project_manager_talent_id is not null then mgr.phone
      else pm.phone::text
    end,
    nm.task_name,
    nm.task_end_date,
    p.payment_url,
    p.id
  from public.projects p
  inner join public.project_contacts pc on pc.project_id = p.id
  inner join public.contacts c on c.id = pc.contact_id and c.status_token = p_portal_token and c.status_token is not null
  left join public.shop_talent mgr on mgr.id = p.project_manager_talent_id
  left join lateral (
    select c2.first_name, c2.last_name, c2.email, c2.phone
    from public.project_contacts pc2
    join public.contacts c2 on c2.id = pc2.contact_id
    where pc2.project_id = p.id
      and (pc2.role ilike '%pm%' or pc2.role ilike '%project manager%' or pc2.role ilike '%manager%' or pc2.role ilike '%internal%' or pc2.role ilike '%tenworks%')
      and (pc2.role not ilike '%client%' and pc2.role not ilike '%customer%' and (pc2.role is null or pc2.role not ilike '%billing%'))
    order by case when pc2.role ilike '%pm%' or pc2.role ilike '%project manager%' then 0 else 1 end
    limit 1
  ) pm on true
  left join lateral (
    select pt.name as task_name, pt.end_date as task_end_date
    from public.project_tasks pt
    where pt.project_id = p.id and (pt.status is null or pt.status is distinct from 'Completed')
    order by pt.start_date asc nulls last
    limit 1
  ) nm on true
  where p.id = p_project_id;
$$;

grant execute on function public.get_project_status(uuid) to anon, authenticated;
grant execute on function public.get_project_status_by_portal(uuid, bigint) to anon, authenticated;
