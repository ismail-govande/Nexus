/**
 * Team & Access (owner only). Invitations, deactivation, reactivation, last login and activity.
 * Reads use the OWNER'S OWN session (so RLS applies). The secret key is used only for the operations that have no
 * user-level equivalent: sending the invitation email, deactivating (status + ban, so the account can no longer refresh
 * its session) and reactivating. Every action is written to the activity log.
 */
import type { Express } from 'express';
import { z } from 'zod';
import { getConfig } from '../../../packages/config/index.js';
import { assertCan } from '../../../packages/permissions/index.js';
import { supabase } from '../../../packages/integrations/supabase.js';
import { dbFail, fail, parse, type AuthedRequest } from './http.js';
import { forgetProfile } from './session.js';

const db = (req: AuthedRequest) => supabase().asUser(req.accessToken!);

async function log(req: AuthedRequest, action: string, targetType: string, targetId: string, detail: Record<string, unknown> = {}, outcome: 'ok' | 'error' = 'ok') {
  // Append-only activity log (owner reads it in the app). Never stores secrets.
  const { error } = await supabase()
    .admin()
    .from('activity_log')
    .insert({ actor_type: 'user', actor_id: req.user!.id, actor_label: req.user!.email ?? req.user!.username, action, target_type: targetType, target_id: targetId, outcome, detail });
  if (error) console.error('activity_log insert failed:', error.message);
}

function requireAdmin() {
  if (!getConfig().supabase.adminConfigured) fail(409, 'Inviting and deactivating need SUPABASE_SECRET_KEY in .env (backend only).');
}

async function employee(req: AuthedRequest, id: string) {
  const { data, error } = await db(req).from('profiles').select('id, email, role, status').eq('id', id).maybeSingle();
  if (error) dbFail(error);
  if (!data) fail(404, 'Team member not found');
  if (data!.role !== 'social_media_manager') fail(422, 'Only Social Media Manager accounts can be changed here');
  if (data!.id === req.user!.id) fail(422, 'You cannot change your own account here');
  return data!;
}

export function registerTeamRoutes(app: Express) {
  const owner = (req: AuthedRequest) => assertCan(req.actor!, 'team.manage');

  app.get('/api/team', async (req: AuthedRequest, res) => {
    owner(req);
    const c = db(req);
    const [p, i] = await Promise.all([
      c.from('profiles').select('id, email, display_name, role, status, last_login_at, deactivated_at, created_at').order('created_at'),
      c.from('invitations').select('id, email, role, status, sent_at, resend_count, accepted_at, expires_at, created_at').order('created_at', { ascending: false }),
    ]);
    if (p.error) dbFail(p.error);
    if (i.error) dbFail(i.error);
    const employeeIds = (p.data ?? []).filter((x) => x.role === 'social_media_manager').map((x) => x.id);
    // Team actions (invites, resends, revokes, deactivations) plus anything the employees themselves did
    const cols = 'id, at, actor_id, actor_label, action, target_type, target_id, outcome';
    const [teamActs, byEmployees] = await Promise.all([
      c.from('activity_log').select(cols).like('action', 'team.%').order('at', { ascending: false }).limit(50),
      employeeIds.length ? c.from('activity_log').select(cols).in('actor_id', employeeIds).order('at', { ascending: false }).limit(50) : Promise.resolve({ data: [], error: null }),
    ]);
    if (teamActs.error) dbFail(teamActs.error);
    if (byEmployees.error) dbFail(byEmployees.error);
    const seen = new Set<number>();
    const activity = [...(teamActs.data ?? []), ...(byEmployees.data ?? [])]
      .filter((a) => (seen.has(a.id) ? false : (seen.add(a.id), true)))
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, 50);
    res.json({ members: p.data ?? [], invitations: i.data ?? [], activity, adminConfigured: getConfig().supabase.adminConfigured, inviteRedirect: `${getConfig().publicUrl}/accept-invite` });
  });

  app.post('/api/team/invite', async (req: AuthedRequest, res) => {
    owner(req);
    requireAdmin();
    const { email: raw } = parse(z.object({ email: z.string().email().max(254) }), req.body);
    const email = raw.trim().toLowerCase();
    if (email === (req.user!.email ?? '').toLowerCase()) fail(422, 'That is your own email');
    const c = db(req);
    const existing = await c.from('profiles').select('id, status').eq('email', email).maybeSingle();
    if (existing.error) dbFail(existing.error);
    if (existing.data) fail(409, `This email already has an account (${existing.data.status}). Use Reactivate or Resend instead.`);

    // 1) The invitation row first (as the owner, so RLS and invited_by are real). The database trigger uses it to
    //    give the new account its role. 2) Then Supabase sends the email.
    const ins = await c.from('invitations').insert({ email, invited_by: req.user!.id }).select('id').single();
    if (ins.error) {
      if (ins.error.code === '23505') fail(409, 'An invitation is already open for this email. Use Resend.');
      dbFail(ins.error);
    }
    const { error } = await supabase().admin().auth.admin.inviteUserByEmail(email, { redirectTo: `${getConfig().publicUrl}/accept-invite` });
    if (error) {
      await c.from('invitations').delete().eq('id', ins.data!.id);
      await log(req, 'team.invite', 'invitation', email, { error: error.message }, 'error');
      fail(502, `Supabase could not send the invitation: ${error.message}`);
    }
    await log(req, 'team.invite', 'invitation', ins.data!.id, { email });
    res.json({ ok: true, invitationId: ins.data!.id });
  });

  app.post('/api/team/invitations/:id/resend', async (req: AuthedRequest, res) => {
    owner(req);
    requireAdmin();
    const c = db(req);
    const { data: inv, error } = await c.from('invitations').select('id, email, status, resend_count').eq('id', String(req.params.id)).maybeSingle();
    if (error) dbFail(error);
    if (!inv) fail(404, 'Invitation not found');
    if (!['pending', 'sent'].includes(inv!.status)) fail(409, `This invitation is ${inv!.status}; send a new one instead.`);
    const r = await supabase().admin().auth.admin.inviteUserByEmail(inv!.email, { redirectTo: `${getConfig().publicUrl}/accept-invite` });
    if (r.error) {
      await log(req, 'team.invite_resend', 'invitation', inv!.id, { error: r.error.message }, 'error');
      fail(502, `Supabase did not resend it: ${r.error.message}`);
    }
    const up = await c
      .from('invitations')
      .update({ resend_count: inv!.resend_count + 1, sent_at: new Date().toISOString(), expires_at: new Date(Date.now() + 7 * 86400000).toISOString() })
      .eq('id', inv!.id);
    if (up.error) dbFail(up.error);
    await log(req, 'team.invite_resend', 'invitation', inv!.id);
    res.json({ ok: true });
  });

  app.post('/api/team/invitations/:id/revoke', async (req: AuthedRequest, res) => {
    owner(req);
    const c = db(req);
    const { data: inv, error } = await c.from('invitations').select('id, email, status, auth_user_id').eq('id', String(req.params.id)).maybeSingle();
    if (error) dbFail(error);
    if (!inv) fail(404, 'Invitation not found');
    if (!['pending', 'sent'].includes(inv!.status)) fail(409, `This invitation is already ${inv!.status}`);
    const up = await c.from('invitations').update({ status: 'revoked' }).eq('id', inv!.id);
    if (up.error) dbFail(up.error);
    // An account created by the invitation but never confirmed is removed, so the old link can never be used.
    if (inv!.auth_user_id && getConfig().supabase.adminConfigured) {
      const prof = await c.from('profiles').select('status').eq('id', inv!.auth_user_id).maybeSingle();
      if (prof.data?.status === 'invited') await supabase().admin().auth.admin.deleteUser(inv!.auth_user_id);
    }
    await log(req, 'team.invite_revoke', 'invitation', inv!.id);
    res.json({ ok: true });
  });

  app.post('/api/team/members/:id/deactivate', async (req: AuthedRequest, res) => {
    owner(req);
    requireAdmin();
    const m = await employee(req, String(req.params.id));
    if (m.status === 'deactivated') fail(409, 'Already deactivated');
    const admin = supabase().admin();
    // Status first: the database denies her everything the moment this lands, even with a live session.
    const s = await admin.from('profiles').update({ status: 'deactivated', deactivated_at: new Date().toISOString() }).eq('id', m.id);
    if (s.error) dbFail(s.error);
    const a = await admin.from('assignments').update({ status: 'cancelled' }).eq('assignee_id', m.id).in('status', ['assigned', 'accepted']);
    if (a.error) dbFail(a.error);
    const ban = await admin.auth.admin.updateUserById(m.id, { ban_duration: '876000h' });
    forgetProfile(m.id);
    await log(req, 'team.deactivate', 'profile', m.id, { email: m.email, banError: ban.error?.message ?? null });
    res.json({ ok: true, sessionBlocked: !ban.error });
  });

  app.post('/api/team/members/:id/reactivate', async (req: AuthedRequest, res) => {
    owner(req);
    requireAdmin();
    const m = await employee(req, String(req.params.id));
    if (m.status !== 'deactivated') fail(409, `This account is ${m.status}`);
    const admin = supabase().admin();
    const ban = await admin.auth.admin.updateUserById(m.id, { ban_duration: 'none' });
    if (ban.error) fail(502, `Supabase could not lift the block: ${ban.error.message}`);
    const s = await admin.from('profiles').update({ status: 'active', deactivated_at: null }).eq('id', m.id);
    if (s.error) dbFail(s.error);
    forgetProfile(m.id);
    await log(req, 'team.reactivate', 'profile', m.id, { email: m.email });
    res.json({ ok: true });
  });
}
