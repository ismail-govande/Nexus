/**
 * Social content workflow API (The Creator Loom's own Instagram). No automatic publishing exists anywhere.
 *
 * Every query runs with the signed-in person's OWN Supabase session, so the database rules decide what happens:
 * the employee only ever sees content assigned to her, can only move it to ready / published, can only read
 * quality-checked files of her items, and can never approve or assign. The backend checks the role as well
 * (social.manage = owner only, social.workspace = owner + employee) so a mistake in one layer is caught by the other.
 */
import crypto from 'node:crypto';
import express, { type Express } from 'express';
import { z } from 'zod';
import { assertCan } from '../../../packages/permissions/index.js';
import { supabase } from '../../../packages/integrations/supabase.js';
import { dbFail, fail, parse, type AuthedRequest } from './http.js';

const db = (req: AuthedRequest) => supabase().asUser(req.accessToken!);
const ITEM_COLS =
  'id, title, topic, format, status, objective, audience, hook, script, caption, hashtags, publishing_instructions, qc_status, rejection_reason, approved_by, approved_at, scheduled_for, published_at, instagram_post_url, created_by_type, created_by_agent, created_at, updated_at';

const ContentFields = z.object({
  title: z.string().trim().min(2).max(200),
  topic: z.string().trim().max(300).optional().nullable(),
  format: z.enum(['reel', 'carousel', 'story', 'post']).optional(),
  objective: z.string().trim().max(500).optional().nullable(),
  audience: z.string().trim().max(500).optional().nullable(),
  hook: z.string().trim().max(500).optional().nullable(),
  script: z.string().max(20000).optional().nullable(),
  caption: z.string().max(2200).optional().nullable(),
  hashtags: z.array(z.string().trim().regex(/^#?[\p{L}\p{N}_]{1,60}$/u)).max(30).optional(),
  publishing_instructions: z.string().max(4000).optional().nullable(),
  scheduled_for: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
});
const normTags = (t?: string[]) => t?.map((x) => (x.startsWith('#') ? x : `#${x}`));
const id = (req: AuthedRequest, k = 'id') => {
  const v = String(req.params[k]);
  if (!/^[0-9a-f-]{36}$/i.test(v)) fail(404, 'Not found');
  return v;
};

export function registerSocialRoutes(app: Express) {
  const manage = (req: AuthedRequest) => assertCan(req.actor!, 'social.manage');
  const workspace = (req: AuthedRequest) => assertCan(req.actor!, 'social.workspace');

  // ---- Both roles (the database narrows the employee to her own assigned items) ---------------------------------
  app.get('/api/social/items', async (req: AuthedRequest, res) => {
    workspace(req);
    const status = typeof req.query.status === 'string' ? req.query.status : null;
    let q = db(req).from('content_items').select(ITEM_COLS).order('scheduled_for', { ascending: true, nullsFirst: false }).order('created_at', { ascending: false }).limit(200);
    if (status) q = q.eq('status', status);
    const [items, assignments] = await Promise.all([q, db(req).from('assignments').select('id, content_item_id, assignee_id, status, due_at, notes, completed_at, created_at').in('status', ['assigned', 'accepted', 'completed'])]);
    if (items.error) dbFail(items.error);
    if (assignments.error) dbFail(assignments.error);
    res.json({ items: items.data ?? [], assignments: assignments.data ?? [] });
  });

  app.get('/api/social/items/:id', async (req: AuthedRequest, res) => {
    workspace(req);
    const itemId = id(req);
    const c = db(req);
    const item = await c.from('content_items').select(ITEM_COLS).eq('id', itemId).maybeSingle();
    if (item.error) dbFail(item.error);
    if (!item.data) fail(404, 'Not found'); // also what the employee sees for anything not assigned to her
    const [assets, assignments, history, published, review] = await Promise.all([
      c.from('content_assets').select('id, kind, storage_path, mime_type, size_bytes, qc_status, created_at').eq('content_item_id', itemId).order('created_at'),
      c.from('assignments').select('id, assignee_id, status, due_at, notes, completed_at, created_at').eq('content_item_id', itemId).order('created_at', { ascending: false }),
      c.from('content_status_history').select('id, from_status, to_status, actor_type, at').eq('content_item_id', itemId).order('id'),
      c.from('publishing_records').select('id, instagram_post_url, published_at, notes, published_by').eq('content_item_id', itemId).order('published_at', { ascending: false }),
      c.from('content_reviews').select('owner_notes, qc_report').eq('content_item_id', itemId).maybeSingle(), // owner only (RLS)
    ]);
    for (const r of [assets, assignments, history, published, review]) if (r.error) dbFail(r.error);
    res.json({ item: item.data, assets: assets.data ?? [], assignments: assignments.data ?? [], history: history.data ?? [], published: published.data ?? [], review: review.data ?? null });
  });

  // A short-lived link to preview or download a file. Storage policies decide whether this person may read it.
  app.get('/api/social/assets/:id/url', async (req: AuthedRequest, res) => {
    workspace(req);
    const c = db(req);
    const a = await c.from('content_assets').select('storage_bucket, storage_path').eq('id', id(req)).maybeSingle();
    if (a.error) dbFail(a.error);
    if (!a.data) fail(404, 'Not found');
    const download = req.query.download === '1' ? a.data!.storage_path.split('/').pop() : undefined;
    const s = await c.storage.from(a.data!.storage_bucket).createSignedUrl(a.data!.storage_path, 600, download ? { download } : undefined);
    if (s.error || !s.data) fail(403, 'This file is not available to you');
    res.json({ url: s.data!.signedUrl, expiresIn: 600 });
  });

  // Employee (or owner) progress: assigned -> ready to publish -> published (with the real Instagram post URL)
  app.post('/api/social/items/:id/progress', async (req: AuthedRequest, res) => {
    workspace(req);
    const itemId = id(req);
    const body = parse(
      z.object({ status: z.enum(['ready_to_publish', 'published']), instagramPostUrl: z.string().trim().regex(/^https:\/\/(www\.)?instagram\.com\/\S+$/i, 'Paste the Instagram post link (https://www.instagram.com/...)').optional(), notes: z.string().max(2000).optional() }),
      req.body,
    );
    if (body.status === 'published' && !body.instagramPostUrl) fail(422, 'Add the Instagram post link to mark it published');
    const c = db(req);
    const patch: Record<string, unknown> = { status: body.status };
    if (body.instagramPostUrl) patch.instagram_post_url = body.instagramPostUrl;
    const up = await c.from('content_items').update(patch).eq('id', itemId).select('id, status').maybeSingle();
    if (up.error) dbFail(up.error);
    if (!up.data) fail(404, 'Not found');
    if (body.status === 'published') {
      const rec = await c.from('publishing_records').insert({ content_item_id: itemId, published_by: req.user!.id, instagram_post_url: body.instagramPostUrl, notes: body.notes ?? null });
      if (rec.error) dbFail(rec.error);
    }
    res.json({ ok: true, status: up.data!.status });
  });

  app.patch('/api/social/assignments/:id', async (req: AuthedRequest, res) => {
    workspace(req);
    const body = parse(z.object({ status: z.enum(['accepted', 'completed']).optional(), notes: z.string().max(2000).optional() }), req.body);
    const patch: Record<string, unknown> = {};
    if (body.status) patch.status = body.status;
    if (body.notes !== undefined) patch.notes = body.notes;
    if (!Object.keys(patch).length) fail(422, 'Nothing to change');
    const up = await db(req).from('assignments').update(patch).eq('id', id(req)).select('id, status, notes').maybeSingle();
    if (up.error) dbFail(up.error);
    if (!up.data) fail(404, 'Not found');
    res.json(up.data);
  });

  app.get('/api/social/published', async (req: AuthedRequest, res) => {
    workspace(req);
    const r = await db(req).from('publishing_records').select('id, content_item_id, instagram_post_url, published_at, notes, content_items(title)').order('published_at', { ascending: false }).limit(200);
    if (r.error) dbFail(r.error);
    res.json(r.data ?? []);
  });

  // ---- Owner only ------------------------------------------------------------------------------------------------
  app.get('/api/social/assignees', async (req: AuthedRequest, res) => {
    manage(req);
    const r = await db(req).from('profiles').select('id, email, display_name').eq('role', 'social_media_manager').eq('status', 'active').order('email');
    if (r.error) dbFail(r.error);
    res.json(r.data ?? []);
  });

  app.post('/api/social/items', async (req: AuthedRequest, res) => {
    manage(req);
    const b = parse(ContentFields, req.body);
    const ins = await db(req).from('content_items').insert({ ...b, hashtags: normTags(b.hashtags) ?? [], created_by_type: 'user', created_by: req.user!.id }).select(ITEM_COLS).single();
    if (ins.error) dbFail(ins.error);
    res.json(ins.data);
  });

  app.patch('/api/social/items/:id', async (req: AuthedRequest, res) => {
    manage(req);
    const b = parse(ContentFields.partial(), req.body);
    if (!Object.keys(b).length) fail(422, 'Nothing to change');
    const up = await db(req).from('content_items').update({ ...b, ...(b.hashtags ? { hashtags: normTags(b.hashtags) } : {}) }).eq('id', id(req)).select(ITEM_COLS).maybeSingle();
    if (up.error) dbFail(up.error);
    if (!up.data) fail(404, 'Not found');
    res.json(up.data);
  });

  // Status changes by the owner (approve, reject, send back, archive...). The database refuses invalid moves.
  app.post('/api/social/items/:id/status', async (req: AuthedRequest, res) => {
    manage(req);
    const b = parse(z.object({ status: z.enum(['idea', 'in_production', 'awaiting_qc', 'awaiting_owner_approval', 'approved', 'rejected', 'archived']), reason: z.string().trim().max(2000).optional() }), req.body);
    if (b.status === 'rejected' && !b.reason) fail(422, 'Give a reason when rejecting');
    const patch: Record<string, unknown> = { status: b.status };
    if (b.status === 'rejected') patch.rejection_reason = b.reason;
    const up = await db(req).from('content_items').update(patch).eq('id', id(req)).select('id, status, approved_at').maybeSingle();
    if (up.error) dbFail(up.error);
    if (!up.data) fail(404, 'Not found');
    res.json(up.data);
  });

  // Manual quality check until the Quality Controller agent exists (Phase 9)
  app.post('/api/social/items/:id/qc', async (req: AuthedRequest, res) => {
    manage(req);
    const b = parse(z.object({ qcStatus: z.enum(['pending', 'passed', 'failed']), notes: z.string().max(4000).optional() }), req.body);
    const c = db(req);
    const itemId = id(req);
    const up = await c.from('content_items').update({ qc_status: b.qcStatus }).eq('id', itemId).select('id, qc_status').maybeSingle();
    if (up.error) dbFail(up.error);
    if (!up.data) fail(404, 'Not found');
    if (b.notes !== undefined) {
      const r = await c.from('content_reviews').upsert({ content_item_id: itemId, owner_notes: b.notes });
      if (r.error) dbFail(r.error);
    }
    res.json(up.data);
  });

  app.post('/api/social/items/:id/assign', async (req: AuthedRequest, res) => {
    manage(req);
    const b = parse(z.object({ assigneeId: z.string().uuid(), dueAt: z.string().datetime().optional(), notes: z.string().max(2000).optional() }), req.body);
    const ins = await db(req)
      .from('assignments')
      .insert({ content_item_id: id(req), assignee_id: b.assigneeId, assigned_by: req.user!.id, due_at: b.dueAt ?? null, notes: b.notes ?? null })
      .select('id, status')
      .single();
    if (ins.error) dbFail(ins.error);
    res.json(ins.data);
  });

  // Upload a finished file (owner). Stored in the PRIVATE "reels" bucket with the owner's own session.
  app.post('/api/social/items/:id/assets', express.raw({ type: () => true, limit: '300mb' }), async (req: AuthedRequest, res) => {
    manage(req);
    const itemId = id(req);
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || body.length === 0) fail(422, 'Choose a file to upload');
    const kind = z.enum(['video', 'thumbnail', 'voiceover', 'captions', 'script']).parse(String(req.headers['x-asset-kind'] ?? 'video'));
    const mime = String(req.headers['content-type'] ?? 'application/octet-stream').split(';')[0].trim();
    const rawName = decodeURIComponent(String(req.headers['x-file-name'] ?? 'file')).normalize('NFKD');
    const safe = rawName.replace(/[^\w.\-]+/g, '_').replace(/^\.+/, '').slice(-80) || 'file';
    const storagePath = `content/${itemId}/${Date.now()}-${safe}`;
    const c = db(req);
    const up = await c.storage.from('reels').upload(storagePath, body, { contentType: mime, upsert: false });
    if (up.error) fail(422, `Upload refused: ${up.error.message}`);
    const ins = await c
      .from('content_assets')
      .insert({ content_item_id: itemId, kind, storage_bucket: 'reels', storage_path: storagePath, mime_type: mime, size_bytes: body.length, checksum_sha256: crypto.createHash('sha256').update(body).digest('hex') })
      .select('id, kind, storage_path, qc_status')
      .single();
    if (ins.error) {
      await c.storage.from('reels').remove([storagePath]);
      dbFail(ins.error);
    }
    res.json(ins.data);
  });

  app.patch('/api/social/assets/:id', async (req: AuthedRequest, res) => {
    manage(req);
    const b = parse(z.object({ qcStatus: z.enum(['pending', 'passed', 'failed']) }), req.body);
    const up = await db(req).from('content_assets').update({ qc_status: b.qcStatus }).eq('id', id(req)).select('id, qc_status').maybeSingle();
    if (up.error) dbFail(up.error);
    if (!up.data) fail(404, 'Not found');
    res.json(up.data);
  });
}
