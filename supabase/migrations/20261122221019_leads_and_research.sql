-- NEXUS migration 2 of 7: leads and business research
-- Purpose: the daily lead-generation engine's data (runs, businesses, the CRM lead record, sources,
-- website checks, research history, geographic coverage). Mirrors the local SQLite schema so existing data
-- can be copied across (legacy_id keeps the old text id for idempotent, verifiable migration).
-- Access: OWNER ONLY. The Social Media Manager has no policy on any table here, so every query returns nothing.
-- Writes by agents and the scheduler happen in the backend with the service role.
-- Depends on: migration 1 (private.is_owner, private.lock_down, private.touch_updated_at).

create table public.lead_runs (
  id               uuid primary key default gen_random_uuid(),
  legacy_id        text unique,
  kind             text not null check (kind in ('daily', 'manual', 'import')),
  run_date         date not null,
  timezone         text not null,
  target           integer not null check (target between 1 and 100),
  status           text not null check (status in ('running', 'succeeded', 'partial', 'failed', 'cancelled')),
  provider         text not null,
  request          jsonb not null default '{}'::jsonb,
  researched       integer not null default 0 check (researched >= 0),
  qualified        integer not null default 0 check (qualified >= 0),
  no_website       integer not null default 0 check (no_website >= 0),
  social_only      integer not null default 0 check (social_only >= 0),
  excluded_website integer not null default 0 check (excluded_website >= 0),
  uncertain        integer not null default 0 check (uncertain >= 0),
  duplicates       integer not null default 0 check (duplicates >= 0),
  rejected_invalid integer not null default 0 check (rejected_invalid >= 0),
  redesign         integer not null default 0 check (redesign >= 0),
  batches          integer not null default 0 check (batches >= 0),
  task_id          uuid, -- FK added in migration 3 (agent_tasks does not exist yet)
  report_paths     jsonb not null default '{}'::jsonb,
  errors           jsonb not null default '[]'::jsonb,
  notes            text,
  started_at       timestamptz not null,
  finished_at      timestamptz,
  created_at       timestamptz not null default now(),
  -- the counts must add up: nothing is invented
  constraint lead_runs_counts_reconcile check (qualified <= researched or status = 'running')
);
create index lead_runs_started_idx on public.lead_runs (started_at desc);
create index lead_runs_status_idx on public.lead_runs (status) where status = 'running';
create index lead_runs_task_idx on public.lead_runs (task_id);

create table public.businesses (
  id                 uuid primary key default gen_random_uuid(),
  legacy_id          text unique,
  name               text not null check (length(name) between 2 and 300),
  normalized_name    text not null,
  normalized_city    text not null default '',
  industry           text not null,
  category           text,
  country            text not null,
  state              text,
  city               text,
  address            text,
  description        text,
  services           text[] not null default '{}',
  phone              text,
  phone_digits       text,
  email              text,
  instagram_url      text,
  facebook_url       text,
  linkedin_url       text,
  contact_page_url   text,
  google_maps_url    text,
  directory_links    text[] not null default '{}',
  social_activity    text,
  reputation         text,
  -- A Maps / Instagram / Facebook / directory listing is never an official website (see website_url).
  website_status     text not null check (website_status in ('NO_WEBSITE_FOUND', 'SOCIAL_MEDIA_ONLY', 'WEBSITE_EXISTS', 'UNCERTAIN')),
  website_url        text,
  website_notes      text,
  opportunity        jsonb,
  verified_fields    jsonb not null default '{}'::jsonb,
  inferred_fields    text[] not null default '{}',
  missing_fields     text[] not null default '{}',
  confidence         text not null check (confidence in ('high', 'medium', 'low')),
  research_date      date not null,
  verification_date  date not null,
  run_id             uuid references public.lead_runs (id) on delete set null,
  provider           text not null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  -- A business recorded as having a website must say which one
  constraint businesses_website_url_present check (website_status <> 'WEBSITE_EXISTS' or website_url is not null)
);
-- Never research or store the same business twice (same normalised name in the same city and country)
create unique index businesses_identity_key on public.businesses (normalized_name, normalized_city, country);
create index businesses_phone_idx on public.businesses (phone_digits) where phone_digits is not null;
create index businesses_geo_industry_idx on public.businesses (country, state, city, industry);
create index businesses_run_idx on public.businesses (run_id);
create index businesses_status_idx on public.businesses (website_status);
create trigger businesses_touch before update on public.businesses for each row execute function private.touch_updated_at();

-- The CRM layer on top of a business. One lead per business.
create table public.leads (
  id               uuid primary key default gen_random_uuid(),
  legacy_id        text unique,
  business_id      uuid not null unique references public.businesses (id) on delete cascade,
  -- primary = qualified (no website); redesign = has an outdated website (kept SEPARATE from the 20-lead target)
  list             text not null check (list in ('primary', 'redesign', 'excluded', 'uncertain')),
  stage            text not null default 'New' check (stage in (
    'New', 'Researched', 'Qualified', 'Ready for outreach', 'Contacted', 'Follow-up required', 'Replied', 'Interested',
    'Meeting scheduled', 'Proposal prepared', 'Proposal sent', 'Negotiation', 'Won', 'Lost', 'Not interested', 'Do not contact')),
  score            integer not null default 0 check (score between 0 and 100),
  score_breakdown  jsonb not null default '{}'::jsonb,
  archived         boolean not null default false,
  contacted_at     timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index leads_list_idx on public.leads (list, archived, score desc);
create index leads_stage_idx on public.leads (stage) where archived = false;
create trigger leads_touch before update on public.leads for each row execute function private.touch_updated_at();

create table public.lead_sources (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references public.businesses (id) on delete cascade,
  url          text not null check (url ~* '^https?://'),
  title        text,
  kind         text not null,
  supports     text,
  accessed_at  timestamptz not null,
  http_status  integer,
  check_note   text,
  checked_at   timestamptz
);
create index lead_sources_business_idx on public.lead_sources (business_id);

create table public.website_checks (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references public.businesses (id) on delete cascade,
  method        text not null,
  query_or_url  text not null,
  result        text not null,
  evidence      text,
  checked_by    text not null, -- e.g. lead-hunter, website-verifier
  at            timestamptz not null default now()
);
create index website_checks_business_idx on public.website_checks (business_id);

-- Every candidate ever researched (qualified or not) so a later run never repeats the work.
create table public.research_history (
  id               uuid primary key default gen_random_uuid(),
  normalized_name  text not null,
  city             text,
  state            text,
  country          text not null,
  industry         text,
  outcome          text not null,
  reason           text,
  business_id      uuid references public.businesses (id) on delete set null,
  run_id           uuid references public.lead_runs (id) on delete set null,
  at               timestamptz not null default now()
);
create index research_history_name_idx on public.research_history (normalized_name, city);
create index research_history_business_idx on public.research_history (business_id);
create index research_history_run_idx on public.research_history (run_id);

create table public.geo_coverage (
  id                  uuid primary key default gen_random_uuid(),
  country             text not null,
  state               text not null,
  city                text not null,
  industry            text not null,
  times               integer not null default 0 check (times >= 0),
  qualified_found     integer not null default 0 check (qualified_found >= 0),
  last_researched_at  timestamptz,
  unique (country, state, city, industry)
);

-- ---------------------------------------------------------------------------------------------
-- RLS: owner only (full access); no other role has any policy, so access is denied.
-- ---------------------------------------------------------------------------------------------
select private.lock_down('public.lead_runs');
select private.lock_down('public.businesses');
select private.lock_down('public.leads');
select private.lock_down('public.lead_sources');
select private.lock_down('public.website_checks');
select private.lock_down('public.research_history');
select private.lock_down('public.geo_coverage');

grant select, insert, update, delete on
  public.lead_runs, public.businesses, public.leads, public.lead_sources,
  public.website_checks, public.research_history, public.geo_coverage
  to authenticated;

create policy lead_runs_owner_all on public.lead_runs for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy businesses_owner_all on public.businesses for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy leads_owner_all on public.leads for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy lead_sources_owner_all on public.lead_sources for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy website_checks_owner_all on public.website_checks for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy research_history_owner_all on public.research_history for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy geo_coverage_owner_all on public.geo_coverage for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
