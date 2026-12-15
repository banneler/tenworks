-- Close the remaining change-order gaps. A non-admin could still move a
-- row out of approved or sent_to_client, edit the text after approval, or
-- delete a signed order. Apply after 20261215233000_change_order_approval_hardening.sql.
-- The portal sign path still uses tenworks.portal_sign. No anon grants.

create or replace function public.guard_change_order_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  admin boolean := coalesce(public.is_admin(), false);
  portal_sign boolean := current_setting('tenworks.portal_sign', true) = '1';
  locked boolean;
begin
  if tg_op = 'INSERT' then
    if new.status in ('client_approved', 'client_rejected') then
      raise exception 'Client sign-off is only accepted from the customer portal';
    end if;
    if admin is not true then
      if new.status is null or new.status not in ('draft', 'pending_approval') then
        new.status := 'draft';
      end if;
    elsif new.status is null or btrim(new.status) = '' then
      new.status := 'draft';
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if old.status in ('approved', 'sent_to_client')
       and new.status is distinct from old.status
       and admin is not true
       and not (
         old.status = 'sent_to_client'
         and new.status in ('client_approved', 'client_rejected')
         and portal_sign
       ) then
      raise exception 'Only an admin can change an approved change order';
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
      if new.description is distinct from old.description
         or new.reason is distinct from old.reason
         or new.cause is distinct from old.cause
         or new.amount is distinct from old.amount
         or new.schedule_impact_days is distinct from old.schedule_impact_days then
        raise exception 'Only an admin can edit a change order after approval';
      end if;
    end if;
  end if;

  return new;
end $$;

create or replace function public.guard_change_order_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(public.is_admin(), false) is not true
     and old.status not in ('draft', 'pending', 'pending_approval') then
    raise exception 'Only an admin can delete an approved change order';
  end if;
  return old;
end $$;

drop trigger if exists project_change_orders_guard_delete on public.project_change_orders;
create trigger project_change_orders_guard_delete
  before delete on public.project_change_orders
  for each row execute function public.guard_change_order_delete();
