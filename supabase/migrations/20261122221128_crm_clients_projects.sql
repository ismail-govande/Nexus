-- NEXUS migration 4 of 7: CRM, clients, projects, website audits, proposals
-- Purpose: everything after a lead is found: the activity timeline and follow-ups, converted clients,
-- website audits (observed facts kept separate from automated estimates and recommendations), proposals
-- (prices are always entered by the owner), and delivery projects.
-- Access: OWNER ONLY. This is sensitive commercial data (client details, pricing). The Social Media Manager
-- has no policy on any of these tables.
-- Depends on: migration 1 (helpers), migration 2 (businesses), migration 3 (agents, approvals).

create table public.clients (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid references public.businesses (id) on delete set null, -- the lead this client came from
  name          text not null check (length(name) between 2 and 300),
  contact_name  text,
  email         text check (email is null or position('@' in email) > 1),
  phone         text,
  country       text,
  status        text not null default 'prospect' check (status in ('prospect', 'active', 'paused', 'former')),
  notes         text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index clients_business_idx on public.clients (business_id);
create index clients_status_idx on public.clients (status);
create trigger clients_touch before update on public.clients for each row execute function private.touch_updated_at();

create table public.crm_activities (
  id            uuid primary key default gen_random_uuid(),
  legacy_id     text unique,
  business_id   uuid references public.businesses (id) on delete cascade,
  client_id     uuid references public.clients (id) on delete cascade,
  kind          text not null check (kind in ('note', 'stage_change', 'call', 'email', 'whatsapp', 'meeting', 'proposal', 'system')),
  direction     text check (direction in ('inbound', 'outbound')),
  content       text not null,
  actor_type    text not null check (actor_type in ('user', 'agent', 'system')),
  actor_id      uuid references public.profiles (id) on delete set null,
  actor_label   text not null,
  occurred_at   timestamptz not null default now(),
  constraint crm_activities_has_subject check (business_id is not null or client_id is not null)
);
create index crm_activities_business_idx on public.crm_activities (business_id, occurred_at desc);
create index crm_activities_client_idx on public.crm_activities (client_id, occurred_at desc);
create index crm_activities_actor_idx on public.crm_activities (actor_id);

create table public.follow_ups (
  id            uuid primary key default gen_random_uuid(),
  legacy_id     text unique,
  business_id   uuid references public.businesses (id) on delete cascade,
  client_id     uuid references public.clients (id) on delete cascade,
  due_date      date not null,
  note          text not null,
  status        text not null default 'open' check (status in ('open', 'done', 'cancelled')),
  created_by_type text not null default 'user' check (created_by_type in ('user', 'agent', 'system')),
  created_at    timestamptz not null default now(),
  done_at       timestamptz,
  constraint follow_ups_has_subject check (business_id is not null or client_id is not null),
  constraint follow_ups_done_consistent check ((status = 'done') = (done_at is not null))
);
create index follow_ups_open_idx on public.follow_ups (due_date) where status = 'open';
create index follow_ups_business_idx on public.follow_ups (business_id);
create index follow_ups_client_idx on public.follow_ups (client_id);

create table public.website_audits (
  id               uuid primary key default gen_random_uuid(),
  business_id      uuid not null references public.businesses (id) on delete cascade,
  kind             text not null check (kind in ('existing_site', 'opportunity_assessment')),
  url              text check (url is null or url ~* '^https?://'),
  status           text not null default 'queued' check (status in ('queued', 'complete', 'failed')),
  summary          text,
  scores           jsonb not null default '{}'::jsonb,
  -- Kept apart on purpose: what was observed, what an automated check estimated, what we recommend
  observations     jsonb not null default '[]'::jsonb,
  estimates        jsonb not null default '[]'::jsonb,
  recommendations  jsonb not null default '[]'::jsonb,
  created_by_agent text references public.agents (id) on delete set null,
  task_id          uuid references public.agent_tasks (id) on delete set null,
  audited_at       timestamptz,
  created_at       timestamptz not null default now(),
  -- A business with no website gets an opportunity assessment, never a fake audit of a site that doesn't exist
  constraint website_audits_existing_has_url check (kind <> 'existing_site' or url is not null),
  constraint website_audits_complete_has_time check (status <> 'complete' or audited_at is not null)
);
create index website_audits_business_idx on public.website_audits (business_id, created_at desc);
create index website_audits_agent_idx on public.website_audits (created_by_agent);
create index website_audits_task_idx on public.website_audits (task_id);

create table public.proposals (
  id               uuid primary key default gen_random_uuid(),
  business_id      uuid references public.businesses (id) on delete set null,
  client_id        uuid references public.clients (id) on delete set null,
  title            text not null,
  status           text not null default 'draft' check (status in ('draft', 'awaiting_approval', 'approved', 'sent', 'accepted', 'rejected', 'expired')),
  currency         text not null default 'USD' check (currency in ('USD', 'INR', 'GBP', 'CAD', 'AUD', 'NZD', 'EUR')),
  line_items       jsonb not null default '[]'::jsonb,
  total_amount     numeric(12, 2) check (total_amount is null or total_amount >= 0), -- set by the owner; never by an agent
  terms            text,
  valid_until      date,
  version          integer not null default 1 check (version >= 1),
  approval_id      uuid references public.approvals (id) on delete restrict,
  created_by_agent text references public.agents (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint proposals_has_subject check (business_id is not null or client_id is not null),
  -- Nothing reaches a client without an approval and an owner-set price
  constraint proposals_sent_needs_approval check (status not in ('sent', 'accepted') or (approval_id is not null and total_amount is not null))
);
create index proposals_business_idx on public.proposals (business_id);
create index proposals_client_idx on public.proposals (client_id);
create index proposals_approval_idx on public.proposals (approval_id);
create index proposals_agent_idx on public.proposals (created_by_agent);
create index proposals_status_idx on public.proposals (status);
create trigger proposals_touch before update on public.proposals for each row execute function private.touch_updated_at();

create table public.projects (
  id            uuid primary key default gen_random_uuid(),
  client_id     uuid not null references public.clients (id) on delete restrict,
  proposal_id   uuid references public.proposals (id) on delete set null,
  name          text not null,
  status        text not null default 'planned' check (status in ('planned', 'active', 'on_hold', 'completed', 'cancelled')),
  scope         text,
  start_date    date,
  due_date      date,
  value_amount  numeric(12, 2) check (value_amount is null or value_amount >= 0),
  currency      text not null default 'USD' check (currency in ('USD', 'INR', 'GBP', 'CAD', 'AUD', 'NZD', 'EUR')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint projects_dates_ordered check (due_date is null or start_date is null or due_date >= start_date)
);
create index projects_client_idx on public.projects (client_id);
create index projects_proposal_idx on public.projects (proposal_id);
create index projects_status_idx on public.projects (status);
create trigger projects_touch before update on public.projects for each row execute function private.touch_updated_at();

create table public.project_updates (
  id           uuid primary key default gen_random_uuid(),
  project_id   uuid not null references public.projects (id) on delete cascade,
  author_id    uuid references public.profiles (id) on delete set null,
  kind         text not null default 'update' check (kind in ('update', 'milestone', 'issue', 'decision')),
  body         text not null,
  created_at   timestamptz not null default now()
);
create index project_updates_project_idx on public.project_updates (project_id, created_at desc);
create index project_updates_author_idx on public.project_updates (author_id);

-- ---------------------------------------------------------------------------------------------
-- RLS: owner only
-- ---------------------------------------------------------------------------------------------
select private.lock_down('public.clients');
select private.lock_down('public.crm_activities');
select private.lock_down('public.follow_ups');
select private.lock_down('public.website_audits');
select private.lock_down('public.proposals');
select private.lock_down('public.projects');
select private.lock_down('public.project_updates');

grant select, insert, update, delete on
  public.clients, public.crm_activities, public.follow_ups, public.website_audits,
  public.proposals, public.projects, public.project_updates
  to authenticated;

create policy clients_owner_all on public.clients for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy crm_activities_owner_all on public.crm_activities for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy follow_ups_owner_all on public.follow_ups for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy website_audits_owner_all on public.website_audits for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy proposals_owner_all on public.proposals for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy projects_owner_all on public.projects for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy project_updates_owner_all on public.project_updates for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
