/**
 * Sessions for both auth modes.
 *   local    — the original single-owner account (SQLite, scrypt). Used when Supabase is not configured, and by tests.
 *   supabase — Supabase Auth (Phase 2). The backend signs people in and keeps the Supabase access/refresh tokens in
 *              httpOnly, SameSite=Strict cookies: page JavaScript can never read them and they are never stored in a
 *              database. The person's ROLE always comes from public.profiles (read with their own token), never from
 *              the token itself, and only an ACTIVE profile gets in.
 */
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import { getConfig } from '../../../packages/config/index.js';
import { audit } from '../../../packages/permissions/index.js';
import type { Role } from '../../../packages/shared-types/index.js';
import { supabase, type Profile } from '../../../packages/integrations/supabase.js';
import { loginRateLimited, userForSession, validatePasswordStrength } from './auth.js';

export type SessionUser = { id: string; username: string; role: Role; email?: string; displayName?: string | null };

export const LOCAL_COOKIE = 'nexus_session';
const AT = 'nexus_at';
const RT = 'nexus_rt';
const REFRESH_MAX_AGE = 30 * 86400;

export function readCookie(req: Request, name: string): string | undefined {
  return String(req.headers.cookie ?? '')
    .split(';')
    .map((c) => c.trim().split('='))
    .find(([k]) => k === name)?.[1];
}

const secureFlag = () => (getConfig().publicUrl.startsWith('https://') ? '; Secure' : '');
export const cookie = (name: string, value: string, maxAgeSec: number) => `${name}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}${secureFlag()}`;

function setTokenCookies(res: Response, t: { accessToken: string; refreshToken: string; expiresAt: number }) {
  const atAge = Math.max(60, t.expiresAt - Math.floor(Date.now() / 1000));
  res.setHeader('Set-Cookie', [cookie(AT, t.accessToken, atAge), cookie(RT, t.refreshToken, REFRESH_MAX_AGE)]);
}
export function clearTokenCookies(res: Response) {
  res.setHeader('Set-Cookie', [cookie(AT, '', 0), cookie(RT, '', 0), cookie(LOCAL_COOKIE, '', 0)]);
}

// ---- Profile cache: a deactivation takes effect within PROFILE_TTL_MS for the backend (immediately in the database)
const PROFILE_TTL_MS = 15_000;
const profiles = new Map<string, { p: Profile | null; at: number }>();
export const forgetProfile = (userId: string) => profiles.delete(userId);

async function profileFor(accessToken: string, userId: string): Promise<Profile | null> {
  const hit = profiles.get(userId);
  if (hit && Date.now() - hit.at < PROFILE_TTL_MS) return hit.p;
  const p = await supabase().ownProfile(accessToken, userId);
  profiles.set(userId, { p, at: Date.now() });
  return p;
}

const toSessionUser = (p: Profile): SessionUser => ({ id: p.id, username: p.display_name || p.email, role: p.role, email: p.email, displayName: p.display_name });

export class SessionError extends Error {
  constructor(
    public status: 401 | 403,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Who is making this request? Returns null when nobody is signed in. Throws SessionError(403) for a signed-in account
 * that is not active (deactivated, never invited, or still invited and unconfirmed).
 */
export async function resolveUser(req: Request, res: Response): Promise<{ user: SessionUser; accessToken?: string } | null> {
  if (getConfig().authProvider === 'local') {
    const u = userForSession(readCookie(req, LOCAL_COOKIE));
    return u ? { user: { id: u.id, username: u.username, role: u.role } } : null;
  }
  const gw = supabase();
  let token = readCookie(req, AT);
  let uid = token ? await gw.verify(token) : null;
  if (!uid) {
    const rt = readCookie(req, RT);
    if (!rt) return null;
    try {
      const t = await gw.refresh(rt);
      setTokenCookies(res, t);
      token = t.accessToken;
      uid = t.userId;
    } catch {
      clearTokenCookies(res);
      return null;
    }
  }
  const p = await profileFor(token!, uid);
  if (!p || p.status !== 'active') {
    clearTokenCookies(res);
    throw new SessionError(403, p ? 'This account is not active. Ask the owner to reactivate it.' : 'This account has no access to NEXUS.');
  }
  return { user: toSessionUser(p), accessToken: token! };
}

const Credentials = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(200) });

/** Supabase-mode auth routes. Local mode keeps the original /api/auth routes in app.ts. */
export function registerSupabaseAuth(app: Express, fail: (status: number, message: string) => never) {
  app.get('/api/auth/state', async (req, res) => {
    try {
      const r = await resolveUser(req, res);
      res.json({ mode: 'supabase', setupRequired: false, user: r ? { id: r.user.id, username: r.user.username, role: r.user.role, email: r.user.email } : null });
    } catch (err) {
      if (err instanceof SessionError) return res.json({ mode: 'supabase', setupRequired: false, user: null, notice: err.message });
      throw err;
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    const parsed = Credentials.safeParse(req.body ?? {});
    if (!parsed.success) fail(422, 'Enter your email and password');
    const { email, password } = parsed.data!;
    if (loginRateLimited(`${req.socket.remoteAddress}|${email.toLowerCase()}`)) fail(429, 'Too many attempts. Wait 10 minutes.');
    let t;
    try {
      t = await supabase().signIn(email, password);
    } catch {
      audit('anonymous', 'auth.login', email.toLowerCase(), undefined, 'denied');
      fail(401, 'Wrong email or password');
    }
    forgetProfile(t!.userId);
    const p = await profileFor(t!.accessToken, t!.userId);
    if (!p || p.status !== 'active') {
      await supabase().signOut(t!.accessToken).catch(() => {});
      audit(`user:${t!.userId}`, 'auth.login', email.toLowerCase(), { reason: p ? p.status : 'no profile' }, 'denied');
      fail(403, p ? 'This account is not active. Ask the owner to reactivate it.' : 'This account has no access to NEXUS.');
    }
    setTokenCookies(res, t!);
    audit(`user:${t!.userId}`, 'auth.login', p!.email);
    res.json({ ok: true, user: { id: p!.id, username: p!.display_name || p!.email, role: p!.role, email: p!.email } });
  });

  app.post('/api/auth/logout', async (req, res) => {
    const at = readCookie(req, AT);
    if (at) {
      const uid = await supabase().verify(at).catch(() => null);
      if (uid) forgetProfile(uid);
      await supabase().signOut(at).catch(() => {});
    }
    clearTokenCookies(res);
    res.json({ ok: true });
  });

  // The invitation link returns the session in the URL fragment (Supabase invites cannot use PKCE). The page posts it
  // here once, removes it from the address bar, and from then on the session lives only in httpOnly cookies.
  app.post('/api/auth/accept-invite', async (req, res) => {
    const body = z.object({ accessToken: z.string().min(20).max(8000), refreshToken: z.string().min(8).max(2000), expiresAt: z.number().int().optional() }).safeParse(req.body ?? {});
    if (!body.success) fail(422, 'This invitation link is incomplete. Ask the owner to resend it.');
    const uid = await supabase().verify(body.data!.accessToken);
    if (!uid) fail(401, 'This invitation link has expired. Ask the owner to resend it.');
    forgetProfile(uid!);
    const p = await profileFor(body.data!.accessToken, uid!);
    if (!p) fail(403, 'This invitation is no longer valid. Ask the owner to resend it.');
    if (p!.status === 'deactivated') fail(403, 'This account is not active. Ask the owner to reactivate it.');
    setTokenCookies(res, { accessToken: body.data!.accessToken, refreshToken: body.data!.refreshToken, expiresAt: body.data!.expiresAt ?? Math.floor(Date.now() / 1000) + 3600 });
    audit(`user:${uid}`, 'auth.invite_accepted', p!.email);
    res.json({ ok: true, email: p!.email, needsPassword: true });
  });

  // Set (or change) your own password, with your own session.
  app.post('/api/auth/password', async (req, res) => {
    const body = z.object({ password: z.string().min(1).max(200) }).safeParse(req.body ?? {});
    if (!body.success) fail(422, 'Enter a password');
    const weak = validatePasswordStrength(body.data!.password);
    if (weak) fail(422, weak);
    const at = readCookie(req, AT);
    const rt = readCookie(req, RT);
    if (!at || !rt) fail(401, 'Sign in again to set your password');
    const uid = await supabase().verify(at!);
    if (!uid) fail(401, 'Sign in again to set your password');
    try {
      await supabase().setPassword({ accessToken: at!, refreshToken: rt! }, body.data!.password);
    } catch (err) {
      fail(422, (err as Error).message);
    }
    forgetProfile(uid!);
    audit(`user:${uid}`, 'auth.password_set', null);
    res.json({ ok: true });
  });
}
