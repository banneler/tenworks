-- Crew suggestions are a log. Accepting one still happens in the app,
-- through the same task_assignments write as a drag onto the matrix.
-- Nothing in this migration assigns a person.
--
-- EXCEPTION: schedule_suggestions and schedule_trade_seeds have no grant to anon.
-- Both tables grant select, insert, update, and delete to authenticated and
-- service_role only. Crew cannot create a suggestion or record an outcome:
-- row security and the guard functions require is_ops() (admin or ops).
-- Trade seeds are created empty. Only an admin can edit them. Drew fills
-- that mapping later. No database scheduler and no extension.

do $$
declare
  task_type text;
  talent_type text;
  trade_type text;
begin
  if to_regclass('public.schedule_suggestions') is null then
    select format_type(a.atttypid, a.atttypmod) into task_type
    from pg_attribute a
    join pg_class c on c.oid = a.attrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'project_tasks' and a.attname = 'id' and not a.attisdropped;
    select format_type(a.atttypid, a.atttypmod) into talent_type
    from pg_attribute a
    join pg_class c on c.oid = a.attrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'shop_talent' and a.attname = 'id' and not a.attisdropped;
    if task_type is null or talent_type is null then
      raise exception 'schedule_suggestions was not created; a referenced id column is missing';
    end if;
    execute format($sql$
      create table public.schedule_suggestions (
        id uuid primary key default gen_random_uuid(),
        batch_id uuid not null,
        task_id %1$s not null references public.project_tasks (id) on delete cascade,
        talent_id %2$s not null references public.shop_talent (id) on delete cascade,
        suggested_date date not null,
        hours numeric not null,
        rank integer not null,
        score numeric not null,
        reason text not null,
        outcome text,
        outcome_talent_id %2$s references public.shop_talent (id) on delete set null,
        created_by uuid not null default auth.uid(),
        created_at timestamptz not null default now(),
        decided_by uuid,
        decided_at timestamptz,
        constraint schedule_suggestions_hours_check check (hours > 0),
        constraint schedule_suggestions_rank_check check (rank > 0),
        constraint schedule_suggestions_outcome_check check (
          outcome is null or outcome in ('accepted', 'swapped', 'rejected')
        )
      )
    $sql$, task_type, talent_type);
  end if;

  if to_regclass('public.schedule_trade_seeds') is null then
    select format_type(a.atttypid, a.atttypmod) into trade_type
    from pg_attribute a
    join pg_class c on c.oid = a.attrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'shop_trades' and a.attname = 'id' and not a.attisdropped;
    select format_type(a.atttypid, a.atttypmod) into talent_type
    from pg_attribute a
    join pg_class c on c.oid = a.attrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'shop_talent' and a.attname = 'id' and not a.attisdropped;
    if trade_type is null or talent_type is null then
      raise exception 'schedule_trade_seeds was not created; a referenced id column is missing';
    end if;
    execute format($sql$
      create table public.schedule_trade_seeds (
        id uuid primary key default gen_random_uuid(),
        trade_id %1$s not null references public.shop_trades (id) on delete cascade,
        talent_id %2$s not null references public.shop_talent (id) on delete cascade,
        created_by uuid not null default auth.uid(),
        created_at timestamptz not null default now(),
        unique (trade_id, talent_id)
      )
    $sql$, trade_type, talent_type);
  end if;
end $$;

create index if not exists idx_schedule_suggestions_batch
  on public.schedule_suggestions (batch_id, rank);
create index if not exists idx_schedule_suggestions_task_date
  on public.schedule_suggestions (task_id, suggested_date);

alter table public.schedule_suggestions enable row level security;
alter table public.schedule_trade_seeds enable row level security;

drop policy if exists "Team reads schedule suggestions" on public.schedule_suggestions;
create policy "Team reads schedule suggestions"
  on public.schedule_suggestions for select to authenticated
  using (true);

drop policy if exists "Ops insert schedule suggestions" on public.schedule_suggestions;
create policy "Ops insert schedule suggestions"
  on public.schedule_suggestions for insert to authenticated
  with check (coalesce(public.is_ops(), false));

drop policy if exists "Ops decide schedule suggestions" on public.schedule_suggestions;
create policy "Ops decide schedule suggestions"
  on public.schedule_suggestions for update to authenticated
  using (coalesce(public.is_ops(), false))
  with check (coalesce(public.is_ops(), false));

drop policy if exists "Ops delete schedule suggestions" on public.schedule_suggestions;
create policy "Ops delete schedule suggestions"
  on public.schedule_suggestions for delete to authenticated
  using (coalesce(public.is_ops(), false));

drop policy if exists "Team reads trade seeds" on public.schedule_trade_seeds;
create policy "Team reads trade seeds"
  on public.schedule_trade_seeds for select to authenticated
  using (true);

drop policy if exists "Admin inserts trade seeds" on public.schedule_trade_seeds;
create policy "Admin inserts trade seeds"
  on public.schedule_trade_seeds for insert to authenticated
  with check (coalesce(public.is_admin(), false));

drop policy if exists "Admin updates trade seeds" on public.schedule_trade_seeds;
create policy "Admin updates trade seeds"
  on public.schedule_trade_seeds for update to authenticated
  using (coalesce(public.is_admin(), false))
  with check (coalesce(public.is_admin(), false));

drop policy if exists "Admin deletes trade seeds" on public.schedule_trade_seeds;
create policy "Admin deletes trade seeds"
  on public.schedule_trade_seeds for delete to authenticated
  using (coalesce(public.is_admin(), false));

revoke all on table public.schedule_suggestions from public, anon, authenticated;
revoke all on table public.schedule_trade_seeds from public, anon, authenticated;
grant select, insert, update, delete on table public.schedule_suggestions to authenticated;
grant select, insert, update, delete on table public.schedule_suggestions to service_role;
grant select, insert, update, delete on table public.schedule_trade_seeds to authenticated;
grant select, insert, update, delete on table public.schedule_trade_seeds to service_role;

create or replace function public.guard_schedule_suggestion()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  claims jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  jwt_role text := coalesce(claims->>'role', '');
begin
  if tg_op = 'DELETE' then
    if jwt_role <> 'service_role' and coalesce(public.is_ops(), false) is not true then
      raise exception 'Only admin or ops can delete a crew suggestion';
    end if;
    return old;
  end if;
  if jwt_role = 'service_role' then
    return new;
  end if;
  if coalesce(public.is_ops(), false) is not true then
    raise exception 'Only admin or ops can suggest or decide crew';
  end if;
  if tg_op = 'INSERT' then
    if new.outcome is not null or new.decided_by is not null or new.outcome_talent_id is not null then
      raise exception 'A new suggestion has no outcome yet';
    end if;
    new.created_by := auth.uid();
    new.decided_by := null;
    new.decided_at := null;
    return new;
  end if;
  if new.task_id is distinct from old.task_id
     or new.talent_id is distinct from old.talent_id
     or new.suggested_date is distinct from old.suggested_date
     or new.hours is distinct from old.hours
     or new.rank is distinct from old.rank
     or new.score is distinct from old.score
     or new.reason is distinct from old.reason
     or new.batch_id is distinct from old.batch_id
     or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at then
    raise exception 'Only the outcome of a suggestion can change';
  end if;
  if old.outcome is not null then
    raise exception 'This suggestion was already decided';
  end if;
  if new.outcome is null or new.outcome not in ('accepted', 'swapped', 'rejected') then
    raise exception 'Outcome must be accepted, swapped, or rejected';
  end if;
  if new.outcome = 'swapped' then
    if new.outcome_talent_id is null or new.outcome_talent_id = new.talent_id then
      raise exception 'A swap names the person who was scheduled';
    end if;
  elsif new.outcome_talent_id is not null then
    raise exception 'Only a swap names another person';
  end if;
  new.decided_by := auth.uid();
  new.decided_at := now();
  return new;
end $$;

drop trigger if exists schedule_suggestions_guard on public.schedule_suggestions;
create trigger schedule_suggestions_guard
  before insert or update or delete on public.schedule_suggestions
  for each row execute function public.guard_schedule_suggestion();

create or replace function public.guard_schedule_trade_seed()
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
  if coalesce(public.is_admin(), false) is not true then
    raise exception 'Only an admin can edit trade seeds';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  new.created_by := coalesce(new.created_by, auth.uid());
  return new;
end $$;

drop trigger if exists schedule_trade_seeds_guard on public.schedule_trade_seeds;
create trigger schedule_trade_seeds_guard
  before insert or update or delete on public.schedule_trade_seeds
  for each row execute function public.guard_schedule_trade_seed();

-- Trigger functions are not called by the app. Default privileges would
-- leave them executable by authenticated, so that grant is removed.
revoke all on function public.guard_schedule_suggestion() from public, anon, authenticated;
revoke all on function public.guard_schedule_trade_seed() from public, anon, authenticated;
