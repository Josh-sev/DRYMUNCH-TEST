create table if not exists public.central_staff (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  source_id text not null,
  full_name text not null,
  email text,
  role text,
  contact text,
  status text,
  source_created_at timestamptz,
  source_updated_at timestamptz,
  source_record jsonb not null default '{}'::jsonb,
  sync_batch_id uuid not null,
  is_current boolean not null default true,
  synced_at timestamptz not null default now(),
  constraint central_staff_org_source_unique unique (organization_id, source_id)
);

create index if not exists central_staff_org_current_idx
  on public.central_staff (organization_id, is_current, full_name);

alter table public.central_staff enable row level security;

drop policy if exists "Super Admin read central staff" on public.central_staff;
create policy "Super Admin read central staff"
  on public.central_staff
  for select
  to authenticated
  using (private.is_super_admin());

grant select on public.central_staff to authenticated;

create table if not exists public.central_activity_logs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  source_id text not null,
  module text,
  action text not null,
  actor_source_id text,
  actor_name text,
  actor_role text,
  source_created_at timestamptz,
  source_record jsonb not null default '{}'::jsonb,
  sync_batch_id uuid not null,
  is_current boolean not null default true,
  synced_at timestamptz not null default now(),
  constraint central_activity_logs_org_source_unique unique (organization_id, source_id)
);

create index if not exists central_activity_logs_org_current_date_idx
  on public.central_activity_logs (organization_id, is_current, source_created_at desc);

alter table public.central_activity_logs enable row level security;

drop policy if exists "Super Admin read central activity logs" on public.central_activity_logs;
create policy "Super Admin read central activity logs"
  on public.central_activity_logs
  for select
  to authenticated
  using (private.is_super_admin());

grant select on public.central_activity_logs to authenticated;
