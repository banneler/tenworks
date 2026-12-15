-- Tighten change-order writes. The first trigger only checked
-- pending_approval -> approved. A signed-in non-admin could insert an
-- already-approved row, jump draft -> approved, or edit cost after approval.
-- Apply after 20261215230000_change_orders_and_date_log.sql.
-- This file does not grant anon access.

create or replace function public.assign_change_order_number()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  next_n integer;
begin
  -- Ignore a caller-supplied number. The sequence is assigned here.
  select coalesce(max((substring(co_number from '([0-9]+)$'))::integer), 0) + 1
    into next_n
    from public.project_change_orders
    where project_id = new.project_id;
  new.co_number := 'CO-' || lpad(next_n::text, 3, '0');
  return new;
end $$;

create or replace function public.guard_change_order_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  admin boolean := coalesce(public.is_admin(), false);
  locked boolean;
begin
  if tg_op = 'INSERT' then
    if new.status in ('client_approved', 'client_rejected') then
      raise exception 'Client sign-off is only accepted from the customer portal';
    end if;
    if admin is not true then
      -- Non-admins can only create a draft or a request for approval.
      if new.status is null or new.status not in ('draft', 'pending_approval') then
        new.status := 'draft';
      end if;
    elsif new.status is null or btrim(new.status) = '' then
      new.status := 'draft';
    end if;
    return new;
  end if;

  if old.status in ('client_approved', 'client_rejected')
     and new.status is distinct from old.status
     and admin is not true then
    raise exception 'Only an admin can change a signed change order';
  end if;

  if new.status is distinct from old.status and new.status in ('approved', 'sent_to_client') then
    if admin is not true then
      raise exception 'Only an admin can approve a change order or send it to the client';
    end if;
    if new.status = 'approved' then
      new.approved_by := auth.uid();
      if new.approved_at is null then
        new.approved_at := now();
      end if;
    end if;
  end if;

  if new.status is distinct from old.status and new.status in ('client_approved', 'client_rejected') then
    if current_setting('tenworks.portal_sign', true) is distinct from '1' then
      raise exception 'Client sign-off is only accepted from the customer portal';
    end if;
    if old.status is distinct from 'sent_to_client' then
      raise exception 'This change order is not waiting for the client';
    end if;
  end if;

  locked := old.status in ('approved', 'sent_to_client', 'client_approved', 'client_rejected');
  if locked and admin is not true then
    if new.amount is distinct from old.amount
       or new.schedule_impact_days is distinct from old.schedule_impact_days then
      raise exception 'Only an admin can change cost or schedule impact after approval';
    end if;
  end if;

  return new;
end $$;

drop trigger if exists project_change_orders_guard_status on public.project_change_orders;
create trigger project_change_orders_guard_status
  before insert or update on public.project_change_orders
  for each row execute function public.guard_change_order_status();
