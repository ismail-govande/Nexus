import http from 'node:http';
import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTempData } from './helpers.js';

useTempData();
// The Host allowlist is built from NEXUS_PORT, so pick a real free port first.
const PORT = await new Promise<number>((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const p = (s.address() as net.AddressInfo).port;
    s.close(() => resolve(p));
  });
});
process.env.NEXUS_PORT = String(PORT);
const { createApp } = await import('../apps/backend/src/app.js');
const { bootstrap } = await import('../apps/backend/src/bootstrap.js');
const { closeDb } = await import('../packages/database/index.js');

let server: http.Server;
let base = '';
let cookie = '';
const PW = 'Long-enough-pass1';
const H = { 'Content-Type': 'application/json', 'X-Nexus-Request': '1' };

beforeAll(async () => {
  bootstrap();
  server = createApp().listen(PORT, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${PORT}`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  closeDb();
});

const call = (p: string, init: RequestInit & { headers?: Record<string, string> } = {}) => fetch(base + p, { ...init, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(init.headers ?? {}) } });

describe('API security', () => {
  it('health is public; everything else needs a session', async () => {
    expect((await call('/api/health')).status).toBe(200);
    expect((await call('/api/dashboard')).status).toBe(401);
    expect((await call('/api/leads')).status).toBe(401);
    expect((await call('/api/audit')).status).toBe(401);
  });
  it('rejects unknown Host headers (DNS-rebinding defence)', async () => {
    const res = await new Promise<number>((resolve, reject) => {
      const req = http.request(base + '/api/health', { headers: { Host: 'evil.example' } }, (r) => resolve(r.statusCode ?? 0));
      req.on('error', reject);
      req.end();
    });
    expect(res).toBe(421);
  });
  it('requires the CSRF header on state-changing requests', async () => {
    const res = await call('/api/auth/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'o', password: PW }) });
    expect(res.status).toBe(403);
  });
  it('refuses weak passwords and creates the owner once', async () => {
    expect((await call('/api/auth/setup', { method: 'POST', headers: H, body: JSON.stringify({ username: 'owner', password: 'weak' }) })).status).toBeGreaterThanOrEqual(400);
    const ok = await call('/api/auth/setup', { method: 'POST', headers: H, body: JSON.stringify({ username: 'owner', password: PW }) });
    expect(ok.status).toBe(200);
    const set = ok.headers.get('set-cookie')!;
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/SameSite=Strict/i);
    cookie = set.split(';')[0];
    expect((await call('/api/auth/setup', { method: 'POST', headers: H, body: JSON.stringify({ username: 'again', password: PW }) })).status).toBeGreaterThanOrEqual(400);
  });
  it('serves the dashboard and lead APIs once signed in', async () => {
    const d = await (await call('/api/dashboard')).json();
    expect(d.target).toBe(20);
    expect(d.stats.qualifiedToday).toBe(0);
    expect((await call('/api/leads')).status).toBe(200);
    expect((await call('/api/integrations')).status).toBe(200);
  });
  it('never exposes password hashes or secrets', async () => {
    const text = JSON.stringify(await (await call('/api/dashboard')).json()) + JSON.stringify(await (await call('/api/integrations')).json());
    expect(text).not.toMatch(/scrypt|password_hash|sk-ant/i);
  });
  it('reports disconnected integrations honestly', async () => {
    const ints = (await (await call('/api/integrations')).json()) as { key: string; state: string }[];
    expect(ints.find((i) => i.key === 'elevenlabs')!.state).toBe('not_built');
    expect(ints.find((i) => i.key === 'whatsapp')!.state).toBe('not_built');
    expect(ints.find((i) => i.key === 'anthropic-api')!.state).not.toBe('connected');
  });
  it('rejects invalid input with a 4xx, not a crash', async () => {
    expect((await call('/api/leads/run', { method: 'POST', headers: H, body: JSON.stringify({ target: 9999 }) })).status).toBe(422);
    expect((await call('/api/leads/nope')).status).toBe(404);
  });
  it('logs out and invalidates the session', async () => {
    await call('/api/auth/logout', { method: 'POST', headers: H, body: '{}' });
    expect((await call('/api/dashboard')).status).toBe(401);
  });
  it('returns 404, not a server error, for a lead that does not exist', async () => {
    const login = await call('/api/auth/login', { method: 'POST', headers: H, body: JSON.stringify({ username: 'owner', password: PW }) });
    expect(login.status).toBe(200);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
    for (const [m, path, body] of [['PATCH', '/api/leads/biz_missing', { stage: 'Contacted' }], ['PATCH', '/api/leads/biz_missing/fields', { phone: '1' }], ['POST', '/api/leads/biz_missing/follow-ups', { dueDate: '2030-01-01', note: 'x' }]] as const) {
      expect((await call(path, { method: m, headers: H, body: JSON.stringify(body) })).status, `${m} ${path}`).toBe(404);
    }
  });
});
