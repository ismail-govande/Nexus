import http from 'node:http';
import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTempData } from './helpers.js';

// Supabase mode, with a FAKE gateway: nothing in this file talks to the live Supabase project.
useTempData();
const PORT = await new Promise<number>((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const p = (s.address() as net.AddressInfo).port;
    s.close(() => resolve(p));
  });
});
process.env.NEXUS_PORT = String(PORT);
process.env.NEXUS_AUTH_PROVIDER = 'supabase';
process.env.SUPABASE_URL = 'https://test-project.supabase.co';
process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test_only';
process.env.SUPABASE_SECRET_KEY = 'sb_secret_test_only';

const { createApp } = await import('../apps/backend/src/app.js');
const { bootstrap } = await import('../apps/backend/src/bootstrap.js');
const { closeDb } = await import('../packages/database/index.js');
const { setSupabaseGatewayForTests } = await import('../packages/integrations/supabase.js');
const { forgetProfile } = await import('../apps/backend/src/session.js');
type Profile = import('../packages/integrations/supabase.js').Profile;

const O = '00000000-0000-4000-8000-0000000000a1';
const S = '00000000-0000-4000-8000-0000000000a2';
const D = '00000000-0000-4000-8000-0000000000a4';
const X = '00000000-0000-4000-8000-0000000000a5';
const profiles: Record<string, Profile> = {
  [O]: { id: O, email: 'owner@example.test', display_name: 'Owner', role: 'owner', status: 'active', last_login_at: null },
  [S]: { id: S, email: 'smm@example.test', display_name: 'Sam', role: 'social_media_manager', status: 'active', last_login_at: null },
  [D]: { id: D, email: 'gone@example.test', display_name: null, role: 'social_media_manager', status: 'deactivated', last_login_at: null },
};
const accounts: Record<string, { pw: string; uid: string }> = {
  'owner@example.test': { pw: 'owner-pass-123', uid: O },
  'smm@example.test': { pw: 'smm-pass-1234', uid: S },
  'gone@example.test': { pw: 'gone-pass-1234', uid: D },
  'stranger@example.test': { pw: 'stranger-pass1', uid: X },
};
// access token "at:<uid>:<n>" is valid; "expired:<uid>" is not; refresh token "rt:<uid>"
let n = 0;
const tokens = (uid: string) => ({ accessToken: `at:${uid}:${++n}`, refreshToken: `rt:${uid}`, expiresAt: Math.floor(Date.now() / 1000) + 3600, userId: uid });
const dbCalls: string[] = [];
const fakeDb = new Proxy({}, { get: (_t, prop) => () => { dbCalls.push(String(prop)); throw new Error('fake database: not available in this test'); } });

setSupabaseGatewayForTests({
  async signIn(email, password) {
    const a = accounts[email.toLowerCase()];
    if (!a || a.pw !== password) throw new Error('Invalid login credentials');
    return tokens(a.uid);
  },
  async refresh(rt) {
    const uid = rt.replace(/^rt:/, '');
    if (!rt.startsWith('rt:') || !profiles[uid]) throw new Error('Invalid Refresh Token');
    return tokens(uid);
  },
  async verify(at) {
    const m = /^at:([0-9a-f-]{36}):\d+$/.exec(at);
    return m ? m[1] : null;
  },
  async ownProfile(_at, uid) {
    return profiles[uid] ?? null;
  },
  async setPassword() {},
  async signOut() {},
  asUser: () => fakeDb as never,
  admin: () => fakeDb as never,
});

let server: http.Server;
let base = '';
const H = { 'Content-Type': 'application/json', 'X-Nexus-Request': '1' };
beforeAll(async () => {
  bootstrap();
  server = createApp().listen(PORT, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${PORT}`;
});
afterAll(async () => {
  setSupabaseGatewayForTests(null);
  await new Promise((r) => server.close(r));
  closeDb();
});

const call = (p: string, init: RequestInit & { headers?: Record<string, string> } = {}, jar = '') =>
  fetch(base + p, { ...init, redirect: 'manual', headers: { ...(jar ? { Cookie: jar } : {}), ...(init.headers ?? {}) } });
const cookiesFrom = (r: Response) => r.headers.getSetCookie();
const jarFrom = (r: Response) => cookiesFrom(r).map((c) => c.split(';')[0]).filter((c) => !c.endsWith('=')).join('; ');
async function login(email: string, password: string) {
  return call('/api/auth/login', { method: 'POST', headers: H, body: JSON.stringify({ email, password }) });
}

describe('Supabase sign-in', () => {
  it('reports supabase mode and no user when signed out', async () => {
    const s = await (await call('/api/auth/state')).json();
    expect(s).toMatchObject({ mode: 'supabase', user: null });
  });
  it('rejects a wrong password without setting cookies', async () => {
    const r = await login('owner@example.test', 'nope-nope-123');
    expect(r.status).toBe(401);
    expect(cookiesFrom(r).filter((c) => /nexus_(at|rt)=[^;]+/.test(c))).toEqual([]);
  });
  it('signs the owner in with httpOnly, SameSite=Strict cookies and never returns a token in the body', async () => {
    const r = await login('owner@example.test', 'owner-pass-123');
    expect(r.status).toBe(200);
    const body = await r.text();
    expect(body).not.toMatch(/at:|rt:|token/i);
    const set = cookiesFrom(r);
    for (const name of ['nexus_at', 'nexus_rt']) {
      const c = set.find((x) => x.startsWith(`${name}=`));
      expect(c, name).toBeTruthy();
      expect(c).toMatch(/HttpOnly/);
      expect(c).toMatch(/SameSite=Strict/);
      expect(c).toMatch(/Path=\//);
    }
    const jar = jarFrom(r);
    expect((await call('/api/dashboard', {}, jar)).status).toBe(200);
    expect(await (await call('/api/me', {}, jar)).json()).toMatchObject({ id: O, role: 'owner', mode: 'supabase' });
  });
  it('refuses a deactivated account and an account with no profile, even with the right password', async () => {
    const d = await login('gone@example.test', 'gone-pass-1234');
    expect(d.status).toBe(403);
    expect(await d.text()).toMatch(/not active/);
    const x = await login('stranger@example.test', 'stranger-pass1');
    expect(x.status).toBe(403);
    expect(await x.text()).toMatch(/no access/);
  });
  it('refreshes an expired session from the refresh cookie', async () => {
    const r = await call('/api/me', {}, `nexus_at=expired:${O}; nexus_rt=rt:${O}`);
    expect(r.status).toBe(200);
    expect(cookiesFrom(r).some((c) => c.startsWith('nexus_at=at:'))).toBe(true);
  });
  it('signs out when the refresh token is also invalid', async () => {
    const r = await call('/api/me', {}, `nexus_at=expired:${O}; nexus_rt=bogus`);
    expect(r.status).toBe(401);
  });
  it('signing out clears both session cookies so the next request is signed out', async () => {
    const jar = jarFrom(await login('owner@example.test', 'owner-pass-123'));
    const out = await call('/api/auth/logout', { method: 'POST', headers: H, body: '{}' }, jar);
    expect(out.status).toBe(200);
    const set = cookiesFrom(out);
    for (const name of ['nexus_at', 'nexus_rt']) expect(set.find((c) => c.startsWith(`${name}=;`)), name).toMatch(/Max-Age=0/);
    // what the browser sends afterwards: the cleared cookies are gone
    expect((await call('/api/me', {}, '')).status).toBe(401);
  });
  it('does not accept the old local session cookie in Supabase mode', async () => {
    expect((await call('/api/dashboard', {}, 'nexus_session=anything')).status).toBe(401);
  });
});

describe('the Social Media Manager can reach only her workspace', () => {
  let smmJar = '';
  let ownerJar = '';
  beforeAll(async () => {
    smmJar = jarFrom(await login('smm@example.test', 'smm-pass-1234'));
    ownerJar = jarFrom(await login('owner@example.test', 'owner-pass-123'));
  });

  // Every route the app registers, discovered from Express itself, so a new route can never be forgotten here.
  const routes = () => {
    const app = createApp() as unknown as { router: { stack: { route?: { path: string | string[]; methods: Record<string, boolean> } }[] } };
    const out: { method: string; path: string }[] = [];
    for (const layer of app.router.stack) {
      if (!layer.route) continue;
      for (const p of [layer.route.path].flat()) {
        if (!p.startsWith('/api/')) continue;
        for (const m of Object.keys(layer.route.methods)) out.push({ method: m.toUpperCase(), path: p });
      }
    }
    return out;
  };
  const WORKSPACE = new Set([
    'GET /api/me',
    'GET /api/social/items',
    'GET /api/social/items/:id',
    'GET /api/social/assets/:id/url',
    'POST /api/social/items/:id/progress',
    'PATCH /api/social/assignments/:id',
    'GET /api/social/published',
  ]);
  const PUBLIC = new Set(['GET /api/health', 'GET /api/auth/state', 'POST /api/auth/login', 'POST /api/auth/logout', 'POST /api/auth/accept-invite', 'POST /api/auth/password']);
  const fill = (p: string) => p.replace(/:([a-zA-Z]+)/g, '00000000-0000-4000-8000-00000000ffff');

  it('finds the routes to check', () => {
    expect(routes().length).toBeGreaterThan(50);
  });

  it('refuses her every owner route (leads, CRM, agents, chat, approvals, settings, team, content management...)', async () => {
    const leaks: string[] = [];
    for (const r of routes()) {
      const key = `${r.method} ${r.path}`;
      if (WORKSPACE.has(key) || PUBLIC.has(key)) continue;
      const res = await call(fill(r.path), { method: r.method, headers: H, body: ['GET', 'HEAD'].includes(r.method) ? undefined : '{}' }, smmJar);
      if (res.status !== 403) leaks.push(`${key} -> ${res.status}`);
    }
    expect(leaks).toEqual([]);
  });

  it('lets her through to her workspace routes (the database then narrows what she sees)', async () => {
    for (const key of WORKSPACE) {
      const [method, path] = key.split(' ');
      const res = await call(fill(path), { method, headers: H, body: method === 'GET' ? undefined : JSON.stringify(method === 'POST' ? { status: 'ready_to_publish' } : { notes: 'x' }) }, smmJar);
      expect(res.status, key).not.toBe(403);
      expect(res.status, key).not.toBe(401);
    }
  });

  it('still lets the owner use owner routes', async () => {
    for (const p of ['/api/dashboard', '/api/leads', '/api/agents', '/api/conversations', '/api/approvals', '/api/automations']) {
      expect((await call(p, {}, ownerJar)).status, p).toBe(200);
    }
  });

  it('cuts her off as soon as the owner deactivates her (no waiting for the session to expire)', async () => {
    expect((await call('/api/me', {}, smmJar)).status).toBe(200);
    profiles[S].status = 'deactivated';
    forgetProfile(S); // what the deactivate route does
    const r = await call('/api/me', {}, smmJar);
    expect(r.status).toBe(403);
    expect(await r.text()).toMatch(/not active/);
    profiles[S].status = 'active';
    forgetProfile(S);
  });
});

describe('accepting an invitation', () => {
  it('rejects a missing or invalid link', async () => {
    expect((await call('/api/auth/accept-invite', { method: 'POST', headers: H, body: '{}' })).status).toBe(422);
    expect((await call('/api/auth/accept-invite', { method: 'POST', headers: H, body: JSON.stringify({ accessToken: 'x'.repeat(40), refreshToken: 'y'.repeat(20) }) })).status).toBe(401);
  });
  it('moves the session from the link into httpOnly cookies, then requires a strong password', async () => {
    const t = tokens(S);
    const r = await call('/api/auth/accept-invite', { method: 'POST', headers: H, body: JSON.stringify({ accessToken: t.accessToken, refreshToken: t.refreshToken, expiresAt: t.expiresAt }) });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, needsPassword: true, email: 'smm@example.test' });
    const jar = jarFrom(r);
    expect(cookiesFrom(r).every((c) => /HttpOnly/.test(c))).toBe(true);
    expect((await call('/api/auth/password', { method: 'POST', headers: H, body: JSON.stringify({ password: 'short' }) }, jar)).status).toBe(422);
    expect((await call('/api/auth/password', { method: 'POST', headers: H, body: JSON.stringify({ password: 'a-much-better-pass-42' }) }, jar)).status).toBe(200);
  });
  it('requires the CSRF header on sign-in and invitation endpoints', async () => {
    expect((await call('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(403);
    expect((await call('/api/auth/accept-invite', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(403);
  });
});
