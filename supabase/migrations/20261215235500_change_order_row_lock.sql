-- Stop field-by-field leaks. A non-admin could still change co_number on an
-- approved order or overwrite client_signed_name on a signed order.
-- Apply after 20261215234500_change_order_lock_hardening.sql.
-- The delete guard from that file stays. No anon grants.
-- Admins are unrestricted except the portal-only client_approved / client_rejected rule.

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
  new_row jsonb;
  old_row jsonb;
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

  if tg_op <> 'UPDATE' then
    return new;
  end if;

  if admin is not true then
    -- Always immutable, even on a draft. The portal may set the signature only.
    if new.co_number is distinct from old.co_number
       or new.project_id is distinct from old.project_id
       or new.approved_by is distinct from old.approved_by
       or new.approved_at is distinct from old.approved_at then
      raise exception 'Only an admin can change change-order identity or approval fields';
    end if;
    if portal_sign is not true
       and (new.client_signed_name is distinct from old.client_signed_name
            or new.client_signed_at is distinct from old.client_signed_at) then
      raise exception 'Client signature fields can only be set from the customer portal';
    end if;

    locked := old.status in ('approved', 'sent_to_client', 'client_approved', 'client_rejected');
    if locked then
      new_row := to_jsonb(new) - 'updated_at';
      old_row := to_jsonb(old) - 'updated_at';
      if portal_sign
         and old.status = 'sent_to_client'
         and new.status in ('client_approved', 'client_rejected') then
        -- Portal sign may change status and the signature, and nothing else.
        new_row := new_row - 'status' - 'client_signed_name' - 'client_signed_at';
        old_row := old_row - 'status' - 'client_signed_name' - 'client_signed_at';
      end if;
      if new_row is distinct from old_row then
        raise exception 'Only an admin can change an approved change order';
      end if;
    end if;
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

  if old.status in ('client_approved', 'client_rejected')
     and new.status is distinct from old.status
     and admin is not true then
    raise exception 'Only an admin can change a signed change order';
  end if;

  return new;
end $$;
