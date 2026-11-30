import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { getConfig, dateInTz } from '../../../packages/config/index.js';
import { backupDatabase, getDb } from '../../../packages/database/index.js';
import { assertCan, audit, decideApproval, listApprovals, PermissionError, type Action, type Actor } from '../../../packages/permissions/index.js';
import { recentAudit } from '../../../packages/permissions/audit.js';
import type { Role } from '../../../packages/shared-types/index.js';
import { CRM_STAGES } from '../../../packages/shared-types/index.js';
import { createOwner, createSession, destroySession, findUser, loginRateLimited, userCount, userForSession, verifyPassword, type UserRow } from './auth.js';
import { HttpError, parse, fail, type AuthedRequest } from './http.js';
import { LOCAL_COOKIE, readCookie, registerSupabaseAuth, resolveUser, SessionError, cookie } from './session.js';
import { registerTeamRoutes } from './team.js';
import { registerSocialRoutes } from './social.js';
import { AGENTS } from '../../../packages/agent-orchestrator/agents.js';
import { cancelTask, getTask, listTasks, startTask, taskLogs } from '../../../packages/agent-orchestrator/tasks.js';
import { forget, recall, remember } from '../../../packages/agent-orchestrator/memory.js';
import { getConversation, handleChat, listConversations } from '../../../packages/agent-orchestrator/orchestrator.js';
import { listIntegrations, testIntegration } from '../../../packages/integrations/registry.js';
import { addFollowUp, getLead, leadStats, listLeads, updateBusinessFields, updateLead } from '../../../packages/lead-generation/store.js';
import { listRuns, RunRequest } from '../../../packages/lead-generation/run.js';
import { leadsToCsv } from '../../../packages/lead-generation/report.js';
import { coverageSummary, SECONDARY_MARKETS, US_MARKETS } from '../../../packages/lead-generation/coverage.js';
import { getWeights, PRIORITY_INDUSTRIES, setWeights } from '../../../packages/lead-generation/scoring.js';
import { executeAutomation, getAutomation, listAutomations, updateAutomation } from '../../../packages/automation/scheduler.js';

export { HttpError };

const cookieOf = (req: Request) => readCookie(req, LOCAL_COOKIE);
const sessionCookie = (token: string, maxAgeSec: number) => cookie(LOCAL_COOKIE, token, maxAgeSec);

export function createApp() {
  const cfg = getConfig();
  const app = express();
  app.disable('x-powered-by');

  const extra = (process.env.NEXUS_ALLOWED_HOSTS ?? '').split(',').map((h) => h.trim()).filter(Boolean);
  const allowedHosts = new Set([`127.0.0.1:${cfg.port}`, `localhost:${cfg.port}`, ...extra]);
  // Signed links to private Reel files are served by the Supabase project (preview in <video>, thumbnails)
  const sbOrigin = cfg.supabase.url ? ` ${new URL(cfg.supabase.url).origin}` : '';
  // Hosted: the Netlify site origin(s) that proxy /api here, e.g. NEXUS_ALLOWED_ORIGINS=https://your-site.netlify.app
  const extraOrigins = (process.env.NEXUS_ALLOWED_ORIGINS ?? '').split(',').map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean);
  const devOrigins = new Set([...extraOrigins, `http://127.0.0.1:${cfg.port}`, `http://localhost:${cfg.port}`, 'http://127.0.0.1:5173', 'http://localhost:5173']);

  app.use((req, res, next) => {
    if (!allowedHosts.has(String(req.headers.host))) return res.status(421).send('Misdirected request');
    res.setHeader('Content-Security-Policy', `default-src 'self'; img-src 'self' data:${sbOrigin}; media-src 'self' blob:${sbOrigin}; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  // CSRF: every state-changing API call must carry X-Nexus-Request and (if present) a same-origin Origin.
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    if (req.headers['x-nexus-request'] !== '1') return res.status(403).json({ error: 'Missing X-Nexus-Request header' });
    const origin = req.headers.origin;
    if (origin && origin !== 'null' && !devOrigins.has(origin)) return res.status(403).json({ error: 'Cross-origin request refused' });
    next();
  });

  app.get('/api/health', (_req, res) => res.json({ ok: true, name: 'NEXUS', time: new Date().toISOString(), date: dateInTz(), timezone: cfg.timezone }));

  // ---- Auth -------------------------------------------------------------------------------
  // supabase: Supabase Auth, owner + Social Media Manager (Phase 2). local: the original single-owner login.
  if (cfg.authProvider === 'supabase') {
    registerSupabaseAuth(app, fail);
  } else {
    app.get('/api/auth/state', (req, res) => {
      const user = userForSession(cookieOf(req));
      res.json({ mode: 'local', setupRequired: userCount() === 0, user: user ? { id: user.id, username: user.username, role: user.role } : null });
    });
    app.post('/api/auth/setup', (req, res) => {
      const body = parse(z.object({ username: z.string(), password: z.string() }), req.body);
      let user: UserRow;
      try {
        user = createOwner(body.username, body.password);
      } catch (err) {
        throw new HttpError(400, (err as Error).message);
      }
      audit(`user:${user.id}`, 'auth.setup', user.username);
      res.setHeader('Set-Cookie', sessionCookie(createSession(user.id, req.headers['user-agent']), 14 * 86400));
      res.json({ ok: true, user: { id: user.id, username: user.username, role: user.role } });
    });
    app.post('/api/auth/login', (req, res) => {
      const body = parse(z.object({ username: z.string(), password: z.string() }), req.body);
      if (loginRateLimited(`${req.socket.remoteAddress}|${body.username}`)) throw new HttpError(429, 'Too many attempts. Wait 10 minutes.');
      const user = findUser(body.username);
      if (!user || !verifyPassword(body.password, user.password_hash)) {
        audit('anonymous', 'auth.login', body.username, undefined, 'denied');
        throw new HttpError(401, 'Wrong username or password');
      }
      audit(`user:${user.id}`, 'auth.login', user.username);
      res.setHeader('Set-Cookie', sessionCookie(createSession(user.id, req.headers['user-agent']), 14 * 86400));
      res.json({ ok: true, user: { id: user.id, username: user.username, role: user.role } });
    });
    app.post('/api/auth/logout', (req, res) => {
      destroySession(cookieOf(req));
      res.setHeader('Set-Cookie', sessionCookie('', 0));
      res.json({ ok: true });
    });
  }

  // ---- Everything below requires a signed-in user -----------------------------------------
  app.use('/api', async (req: AuthedRequest, res, next) => {
    try {
      const r = await resolveUser(req, res);
      if (!r) return next(new HttpError(401, 'Sign in required'));
      req.user = r.user;
      req.accessToken = r.accessToken;
      req.actor = { kind: 'user', id: r.user.id, role: r.user.role as Role };
      next();
    } catch (err) {
      next(err instanceof SessionError ? new HttpError(err.status, err.message) : err);
    }
  });
  const can = (req: AuthedRequest, action: Action) => assertCan(req.actor!, action);

  app.get('/api/me', (req: AuthedRequest, res) => {
    can(req, 'profile.self');
    res.json({ id: req.user!.id, username: req.user!.username, role: req.user!.role, email: req.user!.email ?? null, mode: cfg.authProvider });
  });

  // Team & Access and the social workflow need Supabase (accounts, roles and the content database live there)
  app.use(['/api/team', '/api/social'], (_req, _res, next) => next(cfg.authProvider === 'supabase' ? undefined : new HttpError(409, 'This needs Supabase sign-in. Add SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY to .env and restart.')));
  registerTeamRoutes(app);
  registerSocialRoutes(app);

  app.get('/api/dashboard', (req: AuthedRequest, res) => {
    can(req, 'leads.read');
    const db = getDb();
    const stats = leadStats();
    const today = listLeads({ list: 'primary', researchDate: stats.date, limit: 20 });
    res.json({
      user: { username: req.user!.username, role: req.user!.role },
      date: stats.date,
      timezone: cfg.timezone,
      target: cfg.leads.dailyTarget,
      stats,
      todaysLeads: today.map((r) => ({ id: r.id, name: r.name, industry: r.industry, city: r.city, state: r.state, score: r.score, websiteStatus: r.website_status })),
      topLeads: listLeads({ list: 'primary', limit: 5 }).map((r) => ({ id: r.id, name: r.name, city: r.city, state: r.state, score: r.score, industry: r.industry })),
      activeTasks: listTasks(10).filter((t) => ['queued', 'running'].includes(t.status)),
      recentTasks: listTasks(6),
      pendingApprovals: listApprovals('pending').length,
      followUps: db.prepare("SELECT f.*, b.name FROM follow_ups f JOIN businesses b ON b.id = f.business_id WHERE f.status = 'open' ORDER BY f.due_date LIMIT 8").all(),
      integrations: listIntegrations().map((i) => ({ key: i.key, name: i.name, state: i.state, phase: i.phase })),
      automations: listAutomations().map((a) => ({ id: a.id, name: a.name, enabled: !!a.enabled, nextRun: a.nextRun, lastExecution: a.lastExecution })),
      missedExecutions: db.prepare("SELECT e.*, a.name FROM automation_executions e JOIN automations a ON a.id = e.automation_id WHERE e.status = 'missed' AND e.created_at >= datetime('now','-7 days') ORDER BY e.created_at DESC").all(),
      activity: recentAudit(15),
    });
  });

  // ---- Chat (Server-Sent Events) ----------------------------------------------------------
  app.get('/api/conversations', (req: AuthedRequest, res) => {
    can(req, 'chat.use');
    res.json(listConversations(typeof req.query.q === 'string' ? req.query.q : undefined));
  });
  app.get('/api/conversations/:id', (req: AuthedRequest, res) => {
    can(req, 'chat.use');
    const c = getConversation(String(req.params.id));
    if (!c) throw new HttpError(404, 'Conversation not found');
    res.json(c);
  });
  app.delete('/api/conversations/:id', (req: AuthedRequest, res) => {
    can(req, 'chat.use');
    getDb().prepare('UPDATE conversations SET archived = 1 WHERE id = ?').run(String(req.params.id));
    res.json({ ok: true });
  });
  app.post('/api/chat', async (req: AuthedRequest, res) => {
    can(req, 'chat.use');
    const body = parse(z.object({ conversationId: z.string().nullable().default(null), text: z.string().trim().min(1).max(8000) }), req.body);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    try {
      const r = await handleChat({ conversationId: body.conversationId, text: body.text, user: req.actor!, emit: (e) => send(e.type, e), signal: controller.signal });
      send('conversation', { conversationId: r.conversationId });
    } catch (err) {
      send('error', { type: 'error', text: (err as Error).message });
    }
    res.end();
  });

  // ---- Agents & tasks -----------------------------------------------------------------------
  app.get('/api/agents', (req: AuthedRequest, res) => {
    can(req, 'agents.read');
    const counts = getDb().prepare('SELECT agent_id, status, COUNT(*) n FROM agent_tasks GROUP BY agent_id, status').all() as { agent_id: string; status: string; n: number }[];
    res.json(AGENTS.map((a) => ({ ...a, tasks: Object.fromEntries(counts.filter((c) => c.agent_id === a.id).map((c) => [c.status, c.n])) })));
  });
  app.get('/api/tasks', (req: AuthedRequest, res) => {
    can(req, 'agents.read');
    res.json(listTasks(Number(req.query.limit ?? 50)));
  });
  app.get('/api/tasks/:id', (req: AuthedRequest, res) => {
    can(req, 'agents.read');
    const t = getTask(String(req.params.id));
    if (!t) throw new HttpError(404, 'Task not found');
    res.json({ ...t, logs: taskLogs(t.id) });
  });
  app.post('/api/tasks/:id/cancel', (req: AuthedRequest, res) => {
    can(req, 'tasks.cancel');
    const ok = cancelTask(String(req.params.id));
    audit(req.actor!, 'task.cancel', String(req.params.id), { ok });
    res.json({ ok });
  });

  // ---- Leads ----------------------------------------------------------------------------------
  const LeadQuery = z.object({
    list: z.enum(['primary', 'redesign', 'excluded', 'uncertain']).optional(),
    country: z.string().optional(),
    state: z.string().optional(),
    city: z.string().optional(),
    industry: z.string().optional(),
    websiteStatus: z.string().optional(),
    minScore: z.coerce.number().optional(),
    researchDate: z.string().optional(),
    stage: z.string().optional(),
    q: z.string().optional(),
    archived: z.enum(['0', '1']).optional(),
    runId: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(1000).optional(),
  });
  const leadFilters = (q: unknown) => {
    const f = parse(LeadQuery, q);
    return { ...f, archived: f.archived === '1' };
  };
  app.get('/api/leads', (req: AuthedRequest, res) => {
    can(req, 'leads.read');
    res.json(listLeads(leadFilters(req.query)));
  });
  app.get('/api/leads/stats', (req: AuthedRequest, res) => {
    can(req, 'leads.read');
    res.json({ ...leadStats(typeof req.query.date === 'string' ? req.query.date : undefined), target: cfg.leads.dailyTarget, runs: listRuns(10), coverage: coverageSummary() });
  });
  app.get('/api/leads/options', (req: AuthedRequest, res) => {
    can(req, 'leads.read');
    res.json({ industries: PRIORITY_INDUSTRIES, usStates: Object.keys(US_MARKETS), secondaryCountries: Object.keys(SECONDARY_MARKETS), stages: CRM_STAGES, target: cfg.leads.dailyTarget, primaryCountry: cfg.leads.primaryCountry });
  });
  app.get('/api/leads/export.csv', (req: AuthedRequest, res) => {
    can(req, 'leads.export');
    const rows = listLeads(leadFilters(req.query));
    audit(req.actor!, 'leads.export', null, { count: rows.length, filters: req.query });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="nexus-leads-${dateInTz()}.csv"`);
    res.send(leadsToCsv(rows));
  });
  app.get('/api/leads/runs', (req: AuthedRequest, res) => {
    can(req, 'leads.read');
    res.json(listRuns(Number(req.query.limit ?? 30)));
  });
  app.get('/api/leads/runs/:id/report', (req: AuthedRequest, res) => {
    can(req, 'leads.read');
    const run = getDb().prepare('SELECT report_md_path FROM lead_runs WHERE id = ?').get(String(req.params.id)) as { report_md_path: string | null } | undefined;
    if (!run?.report_md_path || !fs.existsSync(run.report_md_path)) throw new HttpError(404, 'Report not available yet');
    res.type('text/markdown').send(fs.readFileSync(run.report_md_path, 'utf8'));
  });
  app.post('/api/leads/run', (req: AuthedRequest, res) => {
    can(req, 'leads.run');
    const body = parse(RunRequest, { ...req.body, kind: 'manual' });
    let task;
    try {
      task = startTask({ agentId: 'lead-hunter', kind: 'leads.daily', title: `Lead generation: ${body.target} in ${body.cities.join(', ') || body.states.join(', ') || body.country}`, input: body, createdBy: `user:${req.user!.id}` });
    } catch (err) {
      throw new HttpError(409, (err as Error).message);
    }
    audit(req.actor!, 'leads.run', null, body);
    res.json(task);
  });
  app.get('/api/leads/:id', (req: AuthedRequest, res) => {
    can(req, 'leads.read');
    const lead = getLead(String(req.params.id));
    if (!lead) throw new HttpError(404, 'Lead not found');
    res.json(lead);
  });
  app.patch('/api/leads/:id', (req: AuthedRequest, res) => {
    can(req, 'leads.update');
    if (!getLead(String(req.params.id))) throw new HttpError(404, 'Lead not found');
    const body = parse(z.object({ stage: z.enum(CRM_STAGES).optional(), archived: z.boolean().optional(), contacted: z.boolean().optional(), note: z.string().max(4000).optional() }), req.body);
    updateLead(String(req.params.id), body, `user:${req.user!.id}`);
    audit(req.actor!, 'leads.update', String(req.params.id), body);
    res.json(getLead(String(req.params.id)));
  });
  app.patch('/api/leads/:id/fields', (req: AuthedRequest, res) => {
    can(req, 'leads.update');
    if (!getLead(String(req.params.id))) throw new HttpError(404, 'Lead not found');
    const body = parse(z.object({ phone: z.string().max(40).optional(), email: z.string().max(200).optional(), address: z.string().max(300).optional(), instagram_url: z.string().max(300).optional(), facebook_url: z.string().max(300).optional(), linkedin_url: z.string().max(300).optional(), description: z.string().max(2000).optional() }), req.body);
    updateBusinessFields(String(req.params.id), body, `user:${req.user!.id}`);
    audit(req.actor!, 'leads.edit', String(req.params.id), Object.keys(body));
    res.json(getLead(String(req.params.id)));
  });
  app.post('/api/leads/:id/follow-ups', (req: AuthedRequest, res) => {
    can(req, 'leads.update');
    if (!getLead(String(req.params.id))) throw new HttpError(404, 'Lead not found');
    const body = parse(z.object({ dueDate: z.string(), note: z.string().min(1).max(1000) }), req.body);
    addFollowUp(String(req.params.id), body.dueDate, body.note, `user:${req.user!.id}`);
    audit(req.actor!, 'leads.follow_up', String(req.params.id), body);
    res.json(getLead(String(req.params.id)));
  });

  // ---- Automations ----------------------------------------------------------------------------
  app.get('/api/automations', (req: AuthedRequest, res) => {
    can(req, 'agents.read');
    res.json(listAutomations());
  });
  app.patch('/api/automations/:id', (req: AuthedRequest, res) => {
    can(req, 'automations.manage');
    const body = parse(z.object({ enabled: z.boolean().optional(), cron: z.string().max(100).optional(), timezone: z.string().max(60).optional() }), req.body);
    try {
      res.json(updateAutomation(String(req.params.id), body, `user:${req.user!.id}`));
    } catch (err) {
      throw new HttpError(422, (err as Error).message);
    }
  });
  app.post('/api/automations/:id/run', (req: AuthedRequest, res) => {
    can(req, 'automations.run');
    getAutomation(String(req.params.id));
    res.json(executeAutomation(String(req.params.id), 'manual', null, `user:${req.user!.id}`));
  });
  app.post('/api/automations/executions/:id/retry', (req: AuthedRequest, res) => {
    can(req, 'automations.run');
    const ex = getDb().prepare('SELECT * FROM automation_executions WHERE id = ?').get(String(req.params.id)) as { automation_id: string; status: string; scheduled_for: string | null } | undefined;
    if (!ex) throw new HttpError(404, 'Execution not found');
    if (!['missed', 'failed'].includes(ex.status)) throw new HttpError(409, `Only missed or failed executions can be retried (this one is ${ex.status})`);
    res.json(executeAutomation(ex.automation_id, 'retry', ex.scheduled_for ? new Date(ex.scheduled_for) : null, `user:${req.user!.id}`));
  });

  // ---- Integrations, approvals, memory, settings, data ----------------------------------------
  app.get('/api/integrations', (req: AuthedRequest, res) => {
    can(req, 'agents.read');
    res.json(listIntegrations());
  });
  app.post('/api/integrations/:key/test', async (req: AuthedRequest, res) => {
    can(req, 'integrations.test');
    const r = await testIntegration(String(req.params.key));
    audit(req.actor!, 'integration.test', String(req.params.key), { state: r.state });
    res.json(r);
  });
  app.get('/api/approvals', (req: AuthedRequest, res) => {
    can(req, 'agents.read');
    res.json(listApprovals());
  });
  app.post('/api/approvals/:id/decision', (req: AuthedRequest, res) => {
    can(req, 'approvals.decide'); // authorise before looking at the request body
    const body = parse(z.object({ decision: z.enum(['approved', 'rejected']) }), req.body);
    res.json(decideApproval(req.actor!, String(req.params.id), body.decision));
  });
  app.get('/api/memory', (req: AuthedRequest, res) => {
    can(req, 'chat.use');
    res.json(recall(200));
  });
  app.post('/api/memory', (req: AuthedRequest, res) => {
    can(req, 'memory.write');
    const body = parse(z.object({ kind: z.enum(['fact', 'decision', 'preference', 'context']), content: z.string().min(3).max(1000) }), req.body);
    try {
      res.json(remember(body.kind, body.content, `user:${req.user!.id}`));
    } catch (err) {
      throw new HttpError(422, (err as Error).message);
    }
  });
  app.delete('/api/memory/:id', (req: AuthedRequest, res) => {
    can(req, 'memory.write');
    res.json({ ok: forget(String(req.params.id)) });
  });
  app.get('/api/settings/scoring', (req: AuthedRequest, res) => {
    can(req, 'leads.read');
    res.json(getWeights());
  });
  app.put('/api/settings/scoring', (req: AuthedRequest, res) => {
    can(req, 'settings.manage');
    const body = parse(z.object({ active: z.number(), industry: z.number(), noWebsite: z.number(), presence: z.number(), contact: z.number(), opportunity: z.number() }), req.body);
    try {
      res.json(setWeights(body));
    } catch (err) {
      throw new HttpError(422, (err as Error).message);
    }
    audit(req.actor!, 'settings.scoring', null, body);
  });
  app.post('/api/data/backup', async (req: AuthedRequest, res) => {
    can(req, 'data.backup');
    const file = await backupDatabase();
    audit(req.actor!, 'data.backup', path.basename(file));
    res.json({ ok: true, file: path.relative(cfg.root, file) });
  });
  app.get('/api/audit', (req: AuthedRequest, res) => {
    can(req, 'settings.manage');
    res.json(recentAudit(200));
  });

  app.use('/api', () => {
    throw new HttpError(404, 'Not found');
  });

  // ---- Desktop UI (built by Vite into dist-web) -----------------------------------------------
  if (fs.existsSync(cfg.paths.webDist)) {
    app.use(express.static(cfg.paths.webDist, { index: 'index.html' }));
    app.get('/*splat', (_req, res) => res.sendFile(path.join(cfg.paths.webDist, 'index.html')));
  } else {
    app.get('/', (_req, res) => res.type('text').send('NEXUS backend is running. Build the UI with `npm run web:build` or start the desktop app with `npm run desktop`.'));
  }

  app.use((err: Error & { status?: number; type?: string }, req: AuthedRequest, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, issues: err.issues });
    if (err instanceof PermissionError) {
      if (req.actor) audit(req.actor, 'permission.denied', req.path, { error: err.message }, 'denied');
      return res.status(403).json({ error: err.message });
    }
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    console.error(err);
    res.status(500).json({ error: err.message || 'Server error' });
  });
  return app;
}
