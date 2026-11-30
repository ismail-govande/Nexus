-- NEXUS migration 5 of 7: social media content workflow (The Creator Loom's own Instagram)
-- Purpose: content items moving Idea -> In production -> Awaiting QC -> Awaiting owner approval -> Approved ->
-- Assigned -> Ready to publish -> Published (or Rejected / Archived); assets; assignments to the Social Media
-- Manager; manual publishing records; performance; a status history.
-- There is NO automatic Instagram publishing anywhere in this schema.
--
-- Who can do what (enforced by RLS policies AND triggers, not just by the UI):
--   agents / backend (service role, no user session): create items, move them idea -> in production ->
--       awaiting QC -> awaiting owner approval. They can NOT approve, assign or publish.
--   owner: everything, including approve / reject / assign. Approval is recorded as the owner's own user id.
--   social_media_manager: sees ONLY items assigned to her that are assigned / ready to publish / published;
--       may change only status (assigned -> ready to publish -> published), instagram_post_url and published_at
--       on them; may add publishing records and update her own assignment status and notes. She can never
--       approve (not even her own work), reassign, edit scripts, or see unassigned or unapproved content.
-- Depends on: migration 1 (profiles, helpers), migration 3 (agents, agent_tasks).

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------
create table public.content_items (
  id                      uuid primary key default gen_random_uuid(),
  title                   text not null check (length(title) between 2 and 200),
  topic                   text,
  format                  text not null default 'reel' check (format in ('reel', 'carousel', 'story', 'post')),
  status                  text not null default 'idea' check (status in (
    'idea', 'in_production', 'awaiting_qc', 'awaiting_owner_approval', 'approved', 'assigned', 'ready_to_publish', 'published', 'rejected', 'archived')),
  objective               text,
  audience                text,
  hook                    text,
  script                  text,
  caption                 text,
  hashtags                text[] not null default '{}' check (cardinality(hashtags) <= 30),
  publishing_instructions text,
  qc_status               text not null default 'pending' check (qc_status in ('pending', 'passed', 'failed')),
  rejection_reason        text,
  approved_by             uuid references public.profiles (id) on delete restrict,
  approved_at             timestamptz,
  scheduled_for           date,
  published_at            timestamptz,
  instagram_post_url      text check (instagram_post_url is null or instagram_post_url ~* '^https://(www\.)?instagram\.com/'),
  created_by_type         text not null default 'agent' check (created_by_type in ('agent', 'user', 'system')),
  created_by_agent        text references public.agents (id) on delete set null,
  created_by              uuid references public.profiles (id) on delete set null,
  source_task_id          uuid references public.agent_tasks (id) on delete set null,
  version                 integer not null default 1 check (version >= 1),
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  -- Content cannot be approved (or beyond) without a passed quality check AND a recorded owner approval
  constraint content_approved_needs_qc_and_owner check (
    status not in ('approved', 'assigned', 'ready_to_publish', 'published')
    or (qc_status = 'passed' and approved_by is not null and approved_at is not null)),
  constraint content_rejected_needs_reason check (status <> 'rejected' or rejection_reason is not null),
  constraint content_published_needs_url check (status <> 'published' or (published_at is not null and instagram_post_url is not null))
);
create index content_items_status_idx on public.content_items (status, created_at desc);
create index content_items_scheduled_idx on public.content_items (scheduled_for) where scheduled_for is not null;
create index content_items_approved_by_idx on public.content_items (approved_by);
create index content_items_created_by_idx on public.content_items (created_by);
create index content_items_agent_idx on public.content_items (created_by_agent);
create index content_items_task_idx on public.content_items (source_task_id);
create trigger content_items_touch before update on public.content_items for each row execute function private.touch_updated_at();

-- Owner-only review data, kept out of content_items so the employee can never read it
create table public.content_reviews (
  content_item_id  uuid primary key references public.content_items (id) on delete cascade,
  owner_notes      text,
  qc_report        jsonb,
  updated_at       timestamptz not null default now()
);
create trigger content_reviews_touch before update on public.content_reviews for each row execute function private.touch_updated_at();

create table public.content_assets (
  id               uuid primary key default gen_random_uuid(),
  content_item_id  uuid not null references public.content_items (id) on delete cascade,
  kind             text not null check (kind in ('video', 'thumbnail', 'voiceover', 'captions', 'script')),
  storage_bucket   text not null default 'reels',
  storage_path     text not null check (storage_path !~ '(^/|\.\.)'),
  mime_type        text,
  size_bytes       bigint check (size_bytes is null or size_bytes >= 0),
  duration_ms      integer check (duration_ms is null or duration_ms >= 0),
  checksum_sha256  text check (checksum_sha256 is null or checksum_sha256 ~ '^[0-9a-f]{64}$'),
  qc_status        text not null default 'pending' check (qc_status in ('pending', 'passed', 'failed')),
  created_at       timestamptz not null default now(),
  unique (storage_bucket, storage_path)
);
create index content_assets_item_idx on public.content_assets (content_item_id);

create table public.assignments (
  id               uuid primary key default gen_random_uuid(),
  content_item_id  uuid not null references public.content_items (id) on delete cascade,
  assignee_id      uuid not null references public.profiles (id) on delete restrict,
  assigned_by      uuid not null references public.profiles (id) on delete restrict,
  status           text not null default 'assigned' check (status in ('assigned', 'accepted', 'completed', 'cancelled')),
  due_at           timestamptz,
  notes            text,
  completed_at     timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint assignments_completed_has_time check (status <> 'completed' or completed_at is not null)
);
create unique index assignments_one_active_per_item on public.assignments (content_item_id) where status in ('assigned', 'accepted');
create index assignments_assignee_idx on public.assignments (assignee_id, status);
create index assignments_assigned_by_idx on public.assignments (assigned_by);
create trigger assignments_touch before update on public.assignments for each row execute function private.touch_updated_at();

create table public.publishing_records (
  id               uuid primary key default gen_random_uuid(),
  content_item_id  uuid not null references public.content_items (id) on delete cascade,
  published_by     uuid not null references public.profiles (id) on delete restrict,
  instagram_post_url text not null check (instagram_post_url ~* '^https://(www\.)?instagram\.com/'),
  published_at     timestamptz not null default now(),
  notes            text,
  created_at       timestamptz not null default now()
);
create index publishing_records_item_idx on public.publishing_records (content_item_id);
create index publishing_records_by_idx on public.publishing_records (published_by);

create table public.content_performance (
  id               uuid primary key default gen_random_uuid(),
  content_item_id  uuid not null references public.content_items (id) on delete cascade,
  captured_at      timestamptz not null default now(),
  source           text not null default 'manual' check (source in ('manual', 'instagram_api')),
  metrics          jsonb not null default '{}'::jsonb,
  captured_by      uuid references public.profiles (id) on delete set null
);
create index content_performance_item_idx on public.content_performance (content_item_id, captured_at desc);
create index content_performance_by_idx on public.content_performance (captured_by);

create table public.content_status_history (
  id               bigint generated always as identity primary key,
  content_item_id  uuid not null references public.content_items (id) on delete cascade,
  from_status      text,
  to_status        text not null,
  actor_id         uuid references public.profiles (id) on delete set null,
  actor_type       text not null check (actor_type in ('user', 'agent', 'system')),
  at               timestamptz not null default now()
);
create index content_status_history_item_idx on public.content_status_history (content_item_id, id);
create index content_status_history_actor_idx on public.content_status_history (actor_id);

-- ---------------------------------------------------------------------------------------------
-- Helper: is the caller an active Social Media Manager with a live assignment for this item?
-- SECURITY DEFINER, pinned search_path, non-exposed schema, keyed on auth.uid().
-- ---------------------------------------------------------------------------------------------
create or replace function private.smm_assigned(item uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.assignments a
    join public.profiles p on p.id = a.assignee_id
    where a.content_item_id = item
      and a.assignee_id = (select auth.uid())
      and a.status in ('assigned', 'accepted', 'completed')
      and p.role = 'social_media_manager' and p.status = 'active'
  );
$$;
revoke all on function private.smm_assigned(uuid) from public, anon;
grant execute on function private.smm_assigned(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- The allowed status transitions per kind of actor
--   service = backend/agents (no user session); owner = signed-in owner; smm = signed-in Social Media Manager
-- ---------------------------------------------------------------------------------------------
create or replace function private.content_transition_allowed(actor text, from_status text, to_status text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select exists (
    select 1 from (values
      ('service', 'idea', 'in_production'),
      ('service', 'in_production', 'awaiting_qc'),
      ('service', 'awaiting_qc', 'awaiting_owner_approval'),
      ('service', 'awaiting_qc', 'in_production'),
      ('service', 'idea', 'archived'),
      ('service', 'in_production', 'archived'),
      ('owner', 'idea', 'in_production'),
      ('owner', 'in_production', 'awaiting_qc'),
      ('owner', 'awaiting_qc', 'awaiting_owner_approval'),
      ('owner', 'awaiting_qc', 'in_production'),
      ('owner', 'awaiting_owner_approval', 'approved'),
      ('owner', 'awaiting_owner_approval', 'rejected'),
      ('owner', 'approved', 'assigned'),
      ('owner', 'assigned', 'approved'),
      ('owner', 'rejected', 'idea'),
      ('owner', 'rejected', 'in_production'),
      ('owner', 'idea', 'archived'),
      ('owner', 'in_production', 'archived'),
      ('owner', 'awaiting_qc', 'archived'),
      ('owner', 'awaiting_owner_approval', 'archived'),
      ('owner', 'approved', 'archived'),
      ('owner', 'assigned', 'archived'),
      ('owner', 'ready_to_publish', 'archived'),
      ('owner', 'published', 'archived'),
      ('owner', 'rejected', 'archived'),
      ('smm', 'assigned', 'ready_to_publish'),
      ('smm', 'ready_to_publish', 'published'),
      ('smm', 'assigned', 'published')
    ) as t(actor, f, t)
    where t.actor = $1 and t.f = $2 and t.t = $3
  );
$$;

create or replace function private.content_items_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  actor text;
  smm_free text[] := array['status', 'instagram_post_url', 'published_at', 'updated_at'];
begin
  if tg_op = 'INSERT' then
    if new.status <> 'idea' then
      raise exception 'content must be created as an idea' using errcode = '42501';
    end if;
    return new;
  end if;

  if uid is null then
    actor := 'service';
  elsif (select private.is_owner()) then
    actor := 'owner';
  elsif (select private.is_social_manager()) then
    actor := 'smm';
  else
    raise exception 'no active role' using errcode = '42501';
  end if;

  -- The employee may only touch status / post URL / published time, and only on her assigned item.
  if actor = 'smm' then
    if (to_jsonb(new) - smm_free) is distinct from (to_jsonb(old) - smm_free) then
      raise exception 'you can only update publishing status and the Instagram post URL' using errcode = '42501';
    end if;
    if not (select private.smm_assigned(old.id)) then
      raise exception 'not assigned to you' using errcode = '42501';
    end if;
  end if;

  -- Nobody edits the approver directly; it is stamped by the transition below
  if new.status is not distinct from old.status
     and (new.approved_by is distinct from old.approved_by or new.approved_at is distinct from old.approved_at) then
    raise exception 'approval fields cannot be edited directly' using errcode = '42501';
  end if;

  if new.status is distinct from old.status then
    if not private.content_transition_allowed(actor, old.status, new.status) then
      raise exception '% cannot move content from % to %', actor, old.status, new.status using errcode = '42501';
    end if;
    if new.status = 'approved' then
      new.approved_by := uid; -- always the signed-in owner's own id; nobody approves on someone else's behalf
      new.approved_at := now();
    end if;
    if new.status = 'published' then
      new.published_at := coalesce(new.published_at, now());
    end if;
  end if;
  return new;
end;
$$;
create trigger content_items_guard_insert before insert on public.content_items for each row execute function private.content_items_guard();
create trigger content_items_guard_update before update on public.content_items for each row execute function private.content_items_guard();

-- Record every status change (who, when) automatically
create or replace function private.content_status_history_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    insert into public.content_status_history (content_item_id, from_status, to_status, actor_id, actor_type)
    values (new.id, case when tg_op = 'UPDATE' then old.status end, new.status, uid, case when uid is null then 'agent' else 'user' end);
  end if;
  return new;
end;
$$;
create trigger content_items_history after insert or update of status on public.content_items
  for each row execute function private.content_status_history_write();

-- Assigning: only an approved item, only to an ACTIVE social media manager, only by the signed-in owner.
-- Creating the assignment moves the item to "assigned" (as the owner, through the same guard).
create or replace function private.assignments_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  item_status text;
begin
  if tg_op = 'INSERT' then
    if uid is null or not (select private.is_owner()) or new.assigned_by is distinct from uid then
      raise exception 'only the signed-in owner can assign content' using errcode = '42501';
    end if;
    if not exists (select 1 from public.profiles p where p.id = new.assignee_id and p.role = 'social_media_manager' and p.status = 'active') then
      raise exception 'assignee must be an active Social Media Manager' using errcode = '23514';
    end if;
    select status into item_status from public.content_items where id = new.content_item_id;
    if item_status is distinct from 'approved' then
      raise exception 'only approved content can be assigned (item is %)', coalesce(item_status, 'missing') using errcode = '23514';
    end if;
    return new;
  end if;

  -- UPDATE
  if uid is not null and (select private.is_social_manager()) and not (select private.is_owner()) then
    -- the employee may only change her own progress and notes
    if old.assignee_id is distinct from uid
       or (to_jsonb(new) - array['status', 'notes', 'completed_at', 'updated_at']) is distinct from (to_jsonb(old) - array['status', 'notes', 'completed_at', 'updated_at']) then
      raise exception 'you can only update status and notes on your own assignment' using errcode = '42501';
    end if;
    if new.status is distinct from old.status
       and not ((old.status = 'assigned' and new.status in ('accepted', 'completed')) or (old.status = 'accepted' and new.status = 'completed')) then
      raise exception 'invalid assignment status change' using errcode = '42501';
    end if;
    if new.status = 'completed' then
      new.completed_at := coalesce(new.completed_at, now());
    end if;
  elsif uid is null then
    -- The backend (no user session) may only CANCEL an assignment, e.g. when the owner deactivates the employee.
    -- It can never create, complete or reassign one.
    if new.status is distinct from 'cancelled' or (to_jsonb(new) - array['status', 'updated_at']) is distinct from (to_jsonb(old) - array['status', 'updated_at']) then
      raise exception 'the backend can only cancel an assignment' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
create trigger assignments_guard_insert before insert on public.assignments for each row execute function private.assignments_guard();
create trigger assignments_guard_update before update on public.assignments for each row execute function private.assignments_guard();

create or replace function private.assignments_after_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.content_items set status = 'assigned' where id = new.content_item_id and status = 'approved';
  return new;
end;
$$;
create trigger assignments_set_item_assigned after insert on public.assignments
  for each row execute function private.assignments_after_insert();

-- Publishing records: append-only for the employee, who may only record her own, on her assigned item
create or replace function private.publishing_records_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
begin
  if uid is null then
    raise exception 'publishing is recorded by a signed-in person, never automatically' using errcode = '42501';
  end if;
  if new.published_by is distinct from uid then
    raise exception 'published_by must be you' using errcode = '42501';
  end if;
  if not ((select private.is_owner()) or (select private.smm_assigned(new.content_item_id))) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger publishing_records_guard_insert before insert on public.publishing_records
  for each row execute function private.publishing_records_guard();

-- ---------------------------------------------------------------------------------------------
-- RLS and grants
-- ---------------------------------------------------------------------------------------------
select private.lock_down('public.content_items');
select private.lock_down('public.content_reviews');
select private.lock_down('public.content_assets');
select private.lock_down('public.assignments');
select private.lock_down('public.publishing_records');
select private.lock_down('public.content_performance');
select private.lock_down('public.content_status_history');

grant select, insert, update, delete on
  public.content_items, public.content_reviews, public.content_assets, public.assignments, public.publishing_records, public.content_performance
  to authenticated;
grant select on public.content_status_history to authenticated;

-- Owner: everything on the workflow tables
create policy content_items_owner_all on public.content_items for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy content_reviews_owner_all on public.content_reviews for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy content_assets_owner_all on public.content_assets for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy assignments_owner_all on public.assignments for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy publishing_records_owner_all on public.publishing_records for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy content_performance_owner_all on public.content_performance for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy content_status_history_owner_select on public.content_status_history for select to authenticated
  using ((select private.is_owner()));

-- Social Media Manager: only items assigned to her, only once approved and assigned
create policy content_items_smm_select on public.content_items for select to authenticated
  using ((select private.smm_assigned(id)) and status in ('assigned', 'ready_to_publish', 'published'));
create policy content_items_smm_update on public.content_items for update to authenticated
  using ((select private.smm_assigned(id)) and status in ('assigned', 'ready_to_publish'))
  with check ((select private.smm_assigned(id)) and status in ('assigned', 'ready_to_publish', 'published'));

-- Assets: only passed-QC assets of items she can already see (the sub-select is itself filtered by RLS)
create policy content_assets_smm_select on public.content_assets for select to authenticated
  using (qc_status = 'passed' and exists (select 1 from public.content_items i where i.id = content_item_id));

-- Her own assignment: read, and update status / notes (the trigger restricts the columns)
create policy assignments_smm_select on public.assignments for select to authenticated
  using (assignee_id = (select auth.uid()) and (select private.is_social_manager()));
create policy assignments_smm_update on public.assignments for update to authenticated
  using (assignee_id = (select auth.uid()) and (select private.is_social_manager()) and status in ('assigned', 'accepted'))
  with check (assignee_id = (select auth.uid()) and (select private.is_social_manager()));

-- Publishing history for her items; she may add a record for an item assigned to her (no edit or delete)
create policy publishing_records_smm_select on public.publishing_records for select to authenticated
  using ((select private.smm_assigned(content_item_id)));
create policy publishing_records_smm_insert on public.publishing_records for insert to authenticated
  with check (published_by = (select auth.uid()) and (select private.smm_assigned(content_item_id)));

-- Relevant performance and status history for her items (read only)
create policy content_performance_smm_select on public.content_performance for select to authenticated
  using ((select private.smm_assigned(content_item_id)));
create policy content_status_history_smm_select on public.content_status_history for select to authenticated
  using ((select private.smm_assigned(content_item_id)));
