-- NEXUS migration 1 of 7: identity and access
-- Purpose: user profiles, the two roles (owner / social_media_manager), invitations, an append-only
-- activity log, and the security helper functions every later policy depends on.
--
-- Security model (read this first):
--   * Deny by default. Nothing in `public` is readable by `anon`. `authenticated` only gets the grants
--     written explicitly below, and every table has Row Level Security enabled.
--   * A user's role is read from public.profiles (which users cannot write). It is NEVER taken from
--     JWT claims or user_metadata, which a user can edit.
--   * Only an ACTIVE profile has any access. Deactivating a profile cuts off data access immediately,
--     even while the user's JWT is still valid.
--   * The backend uses the service_role key (bypasses RLS) for system work. That key never reaches a browser.

-- ---------------------------------------------------------------------------------------------
-- Schemas and default privileges
-- ---------------------------------------------------------------------------------------------
create schema if not exists private;
comment on schema private is 'NEXUS internal helpers. Not exposed through the Data API.';
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;
-- Postgres lets PUBLIC execute every new function by default. Remove that default for functions created by
-- this role from now on (it can only be removed globally, not per schema). Helpers that policies need are
-- granted to `authenticated` explicitly further down.
alter default privileges revoke execute on functions from public;

-- Supabase grants anon/authenticated access to every NEW table in public by default. Turn that off so a
-- table added later without RLS or grants is NOT reachable. Every table below is granted explicitly.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated, public;

-- ---------------------------------------------------------------------------------------------
-- Generic helpers
-- ---------------------------------------------------------------------------------------------
create or replace function private.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Turn on RLS and strip every default privilege from a table. Call once per table, then GRANT explicitly.
create or replace function private.lock_down(tbl regclass)
returns void
language plpgsql
set search_path = ''
as $$
begin
  execute format('alter table %s enable row level security', tbl);
  execute format('revoke all on table %s from public, anon, authenticated', tbl);
end;
$$;
revoke all on function private.lock_down(regclass) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- profiles: one row per person who can sign in
-- ---------------------------------------------------------------------------------------------
create table public.profiles (
  id            uuid primary key references auth.users (id) on delete cascade,
  email         text not null check (email = lower(email) and position('@' in email) > 1),
  display_name  text check (display_name is null or length(display_name) between 1 and 120),
  role          text not null check (role in ('owner', 'social_media_manager')),
  status        text not null default 'invited' check (status in ('invited', 'active', 'deactivated')),
  invited_by    uuid references public.profiles (id) on delete set null,
  last_login_at timestamptz,
  deactivated_at timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint profiles_deactivated_consistent check ((status = 'deactivated') = (deactivated_at is not null))
);
create unique index profiles_email_key on public.profiles (email);
-- Exactly one owner. A second owner (accidental or malicious) is impossible without dropping this index.
create unique index profiles_single_owner on public.profiles ((true)) where role = 'owner';
create index profiles_invited_by_idx on public.profiles (invited_by);
create index profiles_role_status_idx on public.profiles (role, status);
create trigger profiles_touch before update on public.profiles for each row execute function private.touch_updated_at();

-- ---------------------------------------------------------------------------------------------
-- Role helpers. SECURITY DEFINER so policies can read profiles without recursion; each one pins
-- search_path, lives in a non-exposed schema, and is keyed on auth.uid() (a caller can only ask about itself).
-- ---------------------------------------------------------------------------------------------
create or replace function private.is_owner()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.role = 'owner' and p.status = 'active'
  );
$$;

create or replace function private.is_social_manager()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.role = 'social_media_manager' and p.status = 'active'
  );
$$;

revoke all on function private.is_owner(), private.is_social_manager() from public, anon;
grant execute on function private.is_owner(), private.is_social_manager() to authenticated;

-- ---------------------------------------------------------------------------------------------
-- invitations: the owner invites a Social Media Manager by email
-- ---------------------------------------------------------------------------------------------
create table public.invitations (
  id            uuid primary key default gen_random_uuid(),
  email         text not null check (email = lower(email) and position('@' in email) > 1),
  -- Only the employee role can be invited. The owner account is created once, deliberately (see supabase/bootstrap).
  role          text not null default 'social_media_manager' check (role = 'social_media_manager'),
  status        text not null default 'pending' check (status in ('pending', 'sent', 'accepted', 'revoked', 'expired')),
  invited_by    uuid not null references public.profiles (id) on delete restrict,
  auth_user_id  uuid references auth.users (id) on delete set null,
  sent_at       timestamptz,
  resend_count  integer not null default 0 check (resend_count >= 0),
  accepted_at   timestamptz,
  expires_at    timestamptz not null default (now() + interval '7 days'),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
-- At most one live invitation per email address
create unique index invitations_one_open_per_email on public.invitations (email) where status in ('pending', 'sent');
create index invitations_invited_by_idx on public.invitations (invited_by);
create index invitations_auth_user_idx on public.invitations (auth_user_id);
create trigger invitations_touch before update on public.invitations for each row execute function private.touch_updated_at();

-- ---------------------------------------------------------------------------------------------
-- Account creation. When Supabase Auth creates a user, a profile is created ONLY if the owner
-- invited that email. An uninvited sign-up gets no profile, so it has no role and therefore no access.
-- The role always comes from the invitation row, never from anything the user supplied.
-- ---------------------------------------------------------------------------------------------
create or replace function private.handle_auth_user_created()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  inv public.invitations%rowtype;
begin
  select * into inv
  from public.invitations i
  where i.email = lower(new.email) and i.status in ('pending', 'sent') and i.expires_at > now()
  order by i.created_at desc
  limit 1;

  if not found then
    return new; -- not invited: no profile, no access
  end if;

  insert into public.profiles (id, email, role, status, invited_by)
  values (new.id, lower(new.email), inv.role, 'invited', inv.invited_by);

  update public.invitations
  set auth_user_id = new.id, status = 'sent', sent_at = coalesce(sent_at, now())
  where id = inv.id;

  return new;
end;
$$;

-- When the invited person confirms their email (opens the invitation link) the profile becomes active.
-- A deactivated profile is never reactivated by a login; only the owner (via the backend) can do that.
create or replace function private.handle_auth_user_updated()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.email_confirmed_at is not null and old.email_confirmed_at is null then
    update public.profiles set status = 'active' where id = new.id and status = 'invited';
    update public.invitations set status = 'accepted', accepted_at = now()
    where auth_user_id = new.id and status in ('pending', 'sent');
  end if;
  if new.last_sign_in_at is distinct from old.last_sign_in_at and new.last_sign_in_at is not null then
    update public.profiles set last_login_at = new.last_sign_in_at where id = new.id;
  end if;
  return new;
end;
$$;

revoke all on function private.handle_auth_user_created(), private.handle_auth_user_updated() from public, anon, authenticated;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.handle_auth_user_created();
create trigger on_auth_user_updated after update of email_confirmed_at, last_sign_in_at on auth.users
  for each row execute function private.handle_auth_user_updated();

-- ---------------------------------------------------------------------------------------------
-- activity_log: append-only audit trail (who did what). Written by the backend; read by the owner.
-- ---------------------------------------------------------------------------------------------
create table public.activity_log (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  actor_type  text not null check (actor_type in ('user', 'agent', 'system')),
  actor_id    uuid references public.profiles (id) on delete set null,
  actor_label text not null,
  action      text not null,
  target_type text,
  target_id   text,
  outcome     text not null default 'ok' check (outcome in ('ok', 'denied', 'error')),
  detail      jsonb not null default '{}'::jsonb -- must already be redacted: never store secrets here
);
create index activity_log_at_idx on public.activity_log (at desc);
create index activity_log_actor_idx on public.activity_log (actor_id, at desc);
create index activity_log_target_idx on public.activity_log (target_type, target_id);

create or replace function private.activity_log_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'activity_log is append-only' using errcode = '42501';
end;
$$;
create trigger activity_log_no_update before update or delete on public.activity_log
  for each row execute function private.activity_log_append_only();

-- ---------------------------------------------------------------------------------------------
-- RLS and grants
-- ---------------------------------------------------------------------------------------------
select private.lock_down('public.profiles');
select private.lock_down('public.invitations');
select private.lock_down('public.activity_log');

-- profiles: everyone active can read their OWN row; the owner can read all. Nobody can change a role or
-- status through the API: role, status and email are not updatable by `authenticated` (column grant below),
-- so the owner changes them through the backend with the service role.
grant select on public.profiles to authenticated;
grant update (display_name) on public.profiles to authenticated;

create policy profiles_select_self on public.profiles for select to authenticated
  using (id = (select auth.uid()) and status <> 'deactivated');
create policy profiles_select_owner on public.profiles for select to authenticated
  using ((select private.is_owner()));
create policy profiles_update_self on public.profiles for update to authenticated
  using (id = (select auth.uid()) and status = 'active')
  with check (id = (select auth.uid()) and status = 'active');

-- invitations: owner only
grant select, insert, update, delete on public.invitations to authenticated;
create policy invitations_owner_all on public.invitations for all to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));

-- activity_log: the owner can read; nobody can write through the API (the backend inserts as service_role)
grant select on public.activity_log to authenticated;
create policy activity_log_owner_select on public.activity_log for select to authenticated
  using ((select private.is_owner()));
