-- Approve must name a cause. NULL is not in ('internal','external') evaluates to NULL,
-- so the previous check let a null cause through. Apply after
-- 20261216001000_time_extension_requests.sql. Do not edit that file.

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

  if p_cause is null or p_cause not in ('internal','external') then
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
