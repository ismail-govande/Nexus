-- NEXUS migration 6 of 7: private storage for finished Reels
-- Purpose: a PRIVATE bucket for Reel videos, thumbnails and voiceovers. The owner can do everything; the
-- Social Media Manager can only READ files that belong to content assigned to her, approved, and quality-checked.
-- She can never upload, replace, move or delete anything. Agents upload with the backend (service role).
-- Notes:
--   * The bucket is private (public = false). A public bucket would bypass these policies for reads.
--   * Files live at content/<content_item_id>/<file>, recorded in public.content_assets (storage_path).
--   * Upsert (replace) needs INSERT + SELECT + UPDATE; only the owner has all three, deliberately.
-- Depends on: migration 1 (helpers), migration 5 (content_assets, content_items, smm_assigned).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('reels', 'reels', false, 524288000, array['video/mp4', 'video/quicktime', 'image/jpeg', 'image/png', 'audio/mpeg', 'audio/wav', 'text/plain', 'application/x-subrip'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create or replace function private.smm_can_read_object(object_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.content_assets a
    join public.content_items i on i.id = a.content_item_id
    where a.storage_bucket = 'reels'
      and a.storage_path = object_name
      and a.qc_status = 'passed'
      and i.status in ('assigned', 'ready_to_publish', 'published')
      and (select private.smm_assigned(i.id))
  );
$$;
revoke all on function private.smm_can_read_object(text) from public, anon;
grant execute on function private.smm_can_read_object(text) to authenticated;

create policy reels_owner_all on storage.objects for all to authenticated
  using (bucket_id = 'reels' and (select private.is_owner()))
  with check (bucket_id = 'reels' and (select private.is_owner()));

create policy reels_smm_read_assigned on storage.objects for select to authenticated
  using (bucket_id = 'reels' and (select private.smm_can_read_object(name)));
