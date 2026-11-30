-- ONE-TIME owner bootstrap. NOT a migration: it contains your personal email, so it is never committed filled in.
-- Run once in the Supabase SQL editor, after migrations are applied and AFTER you have signed up / been created
-- as a user in Supabase Auth (Authentication -> Users -> Add user, or via the backend).
-- Replace the placeholder, run, then do not keep the filled-in copy anywhere.
-- There can be only one owner (unique index profiles_single_owner); a second insert will fail by design.

insert into public.profiles (id, email, display_name, role, status)
select u.id, lower(u.email), 'Owner', 'owner', 'active'
from auth.users u
where lower(u.email) = lower('REPLACE_WITH_YOUR_EMAIL@example.com');
-- Expect: INSERT 0 1. If it says INSERT 0 0, the email does not match an Auth user.
