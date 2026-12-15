-- Shop briefing insights. Rules write the rows; Gemini only summarizes them.
-- EXCEPTION: shop_insights has no grant to anon. The customer portal and a
-- logged-out shop TV must not read these rows.
-- Apply after 20261216002000_time_extension_cause_required.sql.
-- The morning job is a Vercel cron. This file adds no database scheduler and no extension.

create table if not exists public.shop_insights (
  id uuid primary key default gen_random_uuid(),
  generated_at timestamptz not null default now(),
  run_date date not null,
  project_id integer references public.projects (id) on delete cascade,
  kind text not null,
  severity text not null,
  title text not null,
  detail text,
  evidence jsonb not null default '{}'::jsonb,
  status text not null default 'open',
  change_order_id uuid references public.project_change_orders (id) on delete set null,
  dedupe_key text not null,
  constraint shop_insights_severity_check check (severity in ('low', 'med', 'high')),
  constraint shop_insights_status_check check (status in ('open', 'ack', 'dismissed'))
);

create unique index if not exists shop_insights_open_dedupe_uidx
  on public.shop_insights (dedupe_key)
  where status = 'open';

create index if not exists shop_insights_status_idx
  on public.shop_insights (status, severity, generated_at desc);

alter table public.shop_insights enable row level security;

drop policy if exists "Team reads shop insights" on public.shop_insights;
create policy "Team reads shop insights"
  on public.shop_insights
  for select
  to authenticated
  using (true);

drop policy if exists "Team acknowledges shop insights" on public.shop_insights;
create policy "Team acknowledges shop insights"
  on public.shop_insights
  for update
  to authenticated
  using (true)
  with check (status in ('ack', 'dismissed'));

-- No insert or delete policy for authenticated. The service role bypasses RLS
-- and is the only writer. The grant below is explicit and still cannot insert
-- through RLS.

revoke all on table public.shop_insights from public, anon;
grant select, insert, update, delete on table public.shop_insights to authenticated;
grant all on table public.shop_insights to service_role;

create or replace function public.guard_shop_insight()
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
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;
  if tg_op = 'INSERT' then
    raise exception 'Shop insights are written by the server';
  end if;
  if tg_op = 'DELETE' then
    raise exception 'Shop insights are removed by the server';
  end if;
  if old.status <> 'open' or new.status not in ('ack', 'dismissed') then
    raise exception 'You can only acknowledge or dismiss an open insight';
  end if;
  if (to_jsonb(new) - 'status') is distinct from (to_jsonb(old) - 'status') then
    raise exception 'Only the status can change';
  end if;
  return new;
end $$;

drop trigger if exists shop_insights_guard on public.shop_insights;
create trigger shop_insights_guard
  before insert or update or delete on public.shop_insights
  for each row execute function public.guard_shop_insight();

insert into public.ai_configs (function_id, user_id, persona, voice, custom_instructions)
select
  'shop-briefing',
  null,
  'You are the shop lead at TenWorks in Wichita. You watch the floor, the schedule, hours, materials, and change orders.',
  'Plain and specific. No sales language.',
  'Summarize only the issues the rules already found. Lead with high severity. Do not invent jobs, names, hours, or dates.'
where not exists (
  select 1 from public.ai_configs
  where function_id = 'shop-briefing' and user_id is null
);
