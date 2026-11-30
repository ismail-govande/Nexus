-- NEXUS migration 3 of 7: agents, tasks, approvals, conversations, memory, automations, settings
-- Purpose: the multi-agent operating system. A registry of agents (adding a future agent is one INSERT, no
-- schema change), tasks with sub-tasks and dependencies, step logs, human approvals, chat history, memory,
-- scheduled automations and their execution records.
-- Access: OWNER ONLY. Agents and the scheduler write as the backend (service role); they never hold a user session.
-- Depends on: migration 1 (profiles, helpers), migration 2 (lead_runs).

create table public.agents (
  id            text primary key check (id ~ '^[a-z][a-z0-9-]{1,48}$'),
  name          text not null,
  role          text not null,
  description   text,
  phase         integer not null check (phase between 1 and 11),
  built         boolean not null default false,
  -- The highest risk an agent may perform ON ITS OWN. External actions (email, calls, WhatsApp, posts,
  -- proposals) are never autonomous: they always need an approval row decided by the owner.
  max_risk      text not null default 'read' check (max_risk in ('read', 'write', 'research')),
  tool_scopes   text[] not null default '{}',
  config        jsonb not null default '{}'::jsonb check (config::text !~* '(sk-ant-|service_role|secret|password)'),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create trigger agents_touch before update on public.agents for each row execute function private.touch_updated_at();

create table public.conversations (
  id          uuid primary key default gen_random_uuid(),
  legacy_id   text unique,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  title       text not null,
  archived    boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index conversations_user_idx on public.conversations (user_id, updated_at desc);
create trigger conversations_touch before update on public.conversations for each row execute function private.touch_updated_at();

create table public.messages (
  id               uuid primary key default gen_random_uuid(),
  legacy_id        text unique,
  conversation_id  uuid not null references public.conversations (id) on delete cascade,
  role             text not null check (role in ('user', 'assistant', 'system', 'tool')),
  content          text not null,
  agent_id         text references public.agents (id) on delete set null,
  metadata         jsonb,
  created_at       timestamptz not null default now()
);
create index messages_conversation_idx on public.messages (conversation_id, created_at);
create index messages_agent_idx on public.messages (agent_id);

create table public.agent_tasks (
  id               uuid primary key default gen_random_uuid(),
  legacy_id        text unique,
  agent_id         text not null references public.agents (id) on delete restrict,
  parent_task_id   uuid references public.agent_tasks (id) on delete cascade, -- sub-tasks created by the orchestrator
  kind             text not null,
  title            text not null,
  input            jsonb not null default '{}'::jsonb,
  status           text not null default 'queued' check (status in ('queued', 'running', 'waiting_approval', 'succeeded', 'failed', 'cancelled')),
  progress         numeric(4, 3) not null default 0 check (progress between 0 and 1),
  progress_label   text,
  result           jsonb,
  error            text,
  conversation_id  uuid references public.conversations (id) on delete set null,
  requested_by_type text not null check (requested_by_type in ('user', 'agent', 'schedule', 'system', 'cli')),
  requested_by     uuid references public.profiles (id) on delete set null,
  created_at       timestamptz not null default now(),
  started_at       timestamptz,
  finished_at      timestamptz,
  constraint agent_tasks_not_own_parent check (parent_task_id is distinct from id),
  constraint agent_tasks_finished_consistent check (status not in ('succeeded', 'failed', 'cancelled') or finished_at is not null)
);
create index agent_tasks_status_idx on public.agent_tasks (status, created_at desc);
create index agent_tasks_agent_idx on public.agent_tasks (agent_id, created_at desc);
create index agent_tasks_parent_idx on public.agent_tasks (parent_task_id);
create index agent_tasks_conversation_idx on public.agent_tasks (conversation_id);
create index agent_tasks_requested_by_idx on public.agent_tasks (requested_by);
-- Only one live task per kind (mirrors the local task runner's "already running" rule)
create unique index agent_tasks_one_live_per_kind on public.agent_tasks (kind) where status in ('queued', 'running', 'waiting_approval') and parent_task_id is null;

-- Task B may not start until task A has finished (the orchestrator tracks dependencies here)
create table public.agent_task_dependencies (
  task_id             uuid not null references public.agent_tasks (id) on delete cascade,
  depends_on_task_id  uuid not null references public.agent_tasks (id) on delete cascade,
  primary key (task_id, depends_on_task_id),
  constraint agent_task_dependencies_not_self check (task_id <> depends_on_task_id)
);
create index agent_task_dependencies_reverse_idx on public.agent_task_dependencies (depends_on_task_id);

create or replace function private.agent_task_dependency_no_cycle()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (
    with recursive upstream(id) as (
      select new.depends_on_task_id
      union
      select d.depends_on_task_id from public.agent_task_dependencies d join upstream u on d.task_id = u.id
    )
    select 1 from upstream where id = new.task_id
  ) then
    raise exception 'task dependency cycle' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger agent_task_dependencies_no_cycle before insert or update on public.agent_task_dependencies
  for each row execute function private.agent_task_dependency_no_cycle();

create table public.agent_task_logs (
  id        bigint generated always as identity primary key,
  task_id   uuid not null references public.agent_tasks (id) on delete cascade,
  at        timestamptz not null default now(),
  level     text not null check (level in ('info', 'warn', 'error', 'step')),
  message   text not null,
  tool      text,  -- which tool/integration produced this line (web search, verifier, CRM write, ...)
  data      jsonb
);
create index agent_task_logs_task_idx on public.agent_task_logs (task_id, id);

alter table public.lead_runs
  add constraint lead_runs_task_fk foreign key (task_id) references public.agent_tasks (id) on delete set null;

-- ---------------------------------------------------------------------------------------------
-- approvals: every external or irreversible action needs one, decided by the OWNER, bound to the exact
-- payload (hash), single use. See private.approvals_guard for what the database itself enforces.
-- ---------------------------------------------------------------------------------------------
create table public.approvals (
  id                  uuid primary key default gen_random_uuid(),
  legacy_id           text unique,
  action              text not null,
  risk                text not null default 'external' check (risk in ('write', 'external', 'admin')),
  target              text,
  summary             text not null,
  payload             jsonb not null,
  payload_hash        text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  requested_by_type   text not null check (requested_by_type in ('agent', 'user', 'system')),
  requested_by_agent  text references public.agents (id) on delete set null,
  requested_by        uuid references public.profiles (id) on delete set null,
  task_id             uuid references public.agent_tasks (id) on delete set null,
  status              text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'consumed', 'expired')),
  decided_by          uuid references public.profiles (id) on delete restrict,
  decided_at          timestamptz,
  decision_note       text,
  consumed_at         timestamptz,
  expires_at          timestamptz,
  created_at          timestamptz not null default now(),
  constraint approvals_decision_recorded check (status not in ('approved', 'rejected', 'consumed') or (decided_by is not null and decided_at is not null)),
  constraint approvals_consumption_recorded check (status <> 'consumed' or consumed_at is not null)
);
create index approvals_status_idx on public.approvals (status, created_at desc);
create index approvals_task_idx on public.approvals (task_id);
create index approvals_decided_by_idx on public.approvals (decided_by);
create index approvals_requested_by_idx on public.approvals (requested_by);
create index approvals_agent_idx on public.approvals (requested_by_agent);

create or replace function private.approvals_guard()
returns trigger
language plpgsql
security definer -- runs as its owner so it can call private.is_owner() even when the caller is the backend's service role
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- A new approval can only be created pending. Nothing can pre-approve itself on insert.
    if new.status <> 'pending' then
      raise exception 'approvals must be created pending' using errcode = '42501';
    end if;
    return new;
  end if;

  -- The thing being approved can never change after the request is made (the hash binds it)
  if new.action is distinct from old.action or new.risk is distinct from old.risk or new.target is distinct from old.target
     or new.payload is distinct from old.payload or new.payload_hash is distinct from old.payload_hash
     or new.summary is distinct from old.summary then
    raise exception 'an approval''s content is immutable' using errcode = '42501';
  end if;

  if new.status = old.status then
    return new;
  end if;

  if old.status = 'pending' and new.status in ('approved', 'rejected') then
    -- A decision needs a real, signed-in, active OWNER session. The service role (backend, scheduler,
    -- orchestrator, any agent) has no user identity, so it can never decide an approval.
    if (select auth.uid()) is null or not (select private.is_owner()) or new.decided_by is distinct from (select auth.uid()) then
      raise exception 'only the signed-in owner can approve or reject' using errcode = '42501';
    end if;
    new.decided_at := coalesce(new.decided_at, now());
    return new;
  elsif old.status = 'approved' and new.status = 'consumed' then
    -- Single use. The backend consumes with: update ... where id = $1 and status = 'approved' and payload_hash = $2
    new.consumed_at := coalesce(new.consumed_at, now());
    return new;
  elsif old.status in ('pending', 'approved') and new.status = 'expired' then
    return new;
  end if;

  raise exception 'invalid approval transition % -> %', old.status, new.status using errcode = '42501';
end;
$$;
create trigger approvals_guard_insert before insert on public.approvals for each row execute function private.approvals_guard();
create trigger approvals_guard_update before update on public.approvals for each row execute function private.approvals_guard();

-- ---------------------------------------------------------------------------------------------
-- Memory, automations, settings
-- ---------------------------------------------------------------------------------------------
create table public.memory (
  id          uuid primary key default gen_random_uuid(),
  legacy_id   text unique,
  kind        text not null check (kind in ('fact', 'decision', 'preference', 'context')),
  -- Memory never stores credentials
  content     text not null check (length(content) between 1 and 4000
                and content !~* '(sk-ant-|sk-[a-z0-9]{20,}|api[_ -]?key\s*[:=]|password\s*[:=]|secret\s*[:=]|bearer\s+[a-z0-9._-]{20,})'),
  source      text not null,
  pinned      boolean not null default false,
  created_at  timestamptz not null default now()
);
create index memory_kind_idx on public.memory (kind, pinned desc, created_at desc);

create table public.automations (
  id            uuid primary key default gen_random_uuid(),
  legacy_id     text unique,
  name          text not null,
  description   text not null default '',
  cron          text not null,
  timezone      text not null default 'Asia/Kolkata',
  enabled       boolean not null default true,
  task_kind     text not null,
  task_args     jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create trigger automations_touch before update on public.automations for each row execute function private.touch_updated_at();

create table public.automation_executions (
  id             uuid primary key default gen_random_uuid(),
  legacy_id      text unique,
  automation_id  uuid not null references public.automations (id) on delete cascade,
  scheduled_for  timestamptz,
  trigger        text not null check (trigger in ('schedule', 'manual', 'retry')),
  status         text not null check (status in ('running', 'succeeded', 'failed', 'missed', 'skipped')),
  task_id        uuid references public.agent_tasks (id) on delete set null,
  summary        jsonb,
  error          text,
  started_at     timestamptz,
  finished_at    timestamptz,
  created_at     timestamptz not null default now()
);
create index automation_executions_automation_idx on public.automation_executions (automation_id, created_at desc);
create index automation_executions_task_idx on public.automation_executions (task_id);

create table public.app_settings (
  key         text primary key check (key ~ '^[a-z][a-z0-9._-]{1,80}$' and key !~* '(secret|password|api[_-]?key)'),
  value       jsonb not null check (value::text !~* '(sk-ant-|service_role)'),
  updated_by  uuid references public.profiles (id) on delete set null,
  updated_at  timestamptz not null default now()
);
create index app_settings_updated_by_idx on public.app_settings (updated_by);

create table public.integration_status (
  key              text primary key,
  status           text not null,
  last_success_at  timestamptz,
  last_error       text,
  details          jsonb check (details is null or details::text !~* '(sk-ant-|service_role)'),
  updated_at       timestamptz not null default now()
);

-- ---------------------------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------------------------
select private.lock_down('public.agents');
select private.lock_down('public.conversations');
select private.lock_down('public.messages');
select private.lock_down('public.agent_tasks');
select private.lock_down('public.agent_task_dependencies');
select private.lock_down('public.agent_task_logs');
select private.lock_down('public.approvals');
select private.lock_down('public.memory');
select private.lock_down('public.automations');
select private.lock_down('public.automation_executions');
select private.lock_down('public.app_settings');
select private.lock_down('public.integration_status');

-- Owner: full access to operational tables
grant select, insert, update, delete on
  public.agents, public.conversations, public.messages, public.agent_tasks, public.agent_task_dependencies,
  public.agent_task_logs, public.memory, public.automations, public.automation_executions,
  public.app_settings, public.integration_status
  to authenticated;

create policy agents_owner_all on public.agents for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy agent_tasks_owner_all on public.agent_tasks for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy agent_task_dependencies_owner_all on public.agent_task_dependencies for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy agent_task_logs_owner_all on public.agent_task_logs for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy memory_owner_all on public.memory for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy automations_owner_all on public.automations for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy automation_executions_owner_all on public.automation_executions for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy app_settings_owner_all on public.app_settings for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy integration_status_owner_all on public.integration_status for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));

-- Chat history belongs to the owner who had the conversation
create policy conversations_owner_own on public.conversations for all to authenticated
  using ((select private.is_owner()) and user_id = (select auth.uid()))
  with check ((select private.is_owner()) and user_id = (select auth.uid()));
create policy messages_owner_own on public.messages for all to authenticated
  using ((select private.is_owner()) and exists (select 1 from public.conversations c where c.id = conversation_id and c.user_id = (select auth.uid())))
  with check ((select private.is_owner()) and exists (select 1 from public.conversations c where c.id = conversation_id and c.user_id = (select auth.uid())));

-- Approvals: the owner can read them and DECIDE them (status / decided_by / decided_at / decision_note only).
-- No insert or delete through the API: requests are created by the backend, and history is never deleted.
grant select on public.approvals to authenticated;
grant update (status, decided_by, decided_at, decision_note) on public.approvals to authenticated;
create policy approvals_owner_select on public.approvals for select to authenticated
  using ((select private.is_owner()));
create policy approvals_owner_decide on public.approvals for update to authenticated
  using ((select private.is_owner()) and status = 'pending')
  with check ((select private.is_owner()) and status in ('approved', 'rejected') and decided_by = (select auth.uid()));
