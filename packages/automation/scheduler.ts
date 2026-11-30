import { Cron } from 'croner';
import { getConfig, nowIso } from '../config/index.js';
import { getDb, json, newId } from '../database/index.js';
import { audit } from '../permissions/audit.js';
import { getTask, onTaskUpdate, startTask } from '../agent-orchestrator/tasks.js';

export type AutomationRow = {
  id: string;
  name: string;
  description: string;
  cron: string;
  timezone: string;
  enabled: number;
  task_kind: string;
  task_args_json: string;
  created_at: string;
  updated_at: string;
};
export type ExecutionRow = {
  id: string;
  automation_id: string;
  scheduled_for: string | null;
  trigger: 'schedule' | 'manual' | 'retry';
  status: 'running' | 'succeeded' | 'failed' | 'missed' | 'skipped';
  task_id: string | null;
  summary_json: string | null;
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
};

const AGENT_FOR_KIND: Record<string, string> = { 'leads.daily': 'lead-hunter' };
const jobs = new Map<string, Cron>();

export const DEFAULT_AUTOMATIONS = () => [
  {
    id: 'daily-lead-generation',
    name: 'Daily lead generation',
    description:
      'Find and research 20 qualified international businesses, prioritising USA businesses, that have no identified official website. Collect verified public business information, qualify the opportunities, save them in the CRM and generate a daily report.',
    cron: '0 9 * * *',
    timezone: getConfig().timezone,
    task_kind: 'leads.daily',
    task_args: { target: getConfig().leads.dailyTarget, country: getConfig().leads.primaryCountry, kind: 'daily' },
  },
];

export function ensureDefaultAutomations(): void {
  const db = getDb();
  for (const a of DEFAULT_AUTOMATIONS()) {
    const exists = db.prepare('SELECT id FROM automations WHERE id = ?').get(a.id);
    if (!exists) db.prepare('INSERT INTO automations (id, name, description, cron, timezone, enabled, task_kind, task_args_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)').run(a.id, a.name, a.description, a.cron, a.timezone, a.task_kind, JSON.stringify(a.task_args), nowIso(), nowIso());
  }
}

export function getAutomation(id: string): AutomationRow {
  const row = getDb().prepare('SELECT * FROM automations WHERE id = ?').get(id) as AutomationRow | undefined;
  if (!row) throw new Error('Automation not found');
  return row;
}

/** Next occurrence after `from` (default now) in the automation's timezone. */
export function nextOccurrence(a: Pick<AutomationRow, 'cron' | 'timezone'>, from = new Date()): Date | null {
  return new Cron(a.cron, { timezone: a.timezone, paused: true }).nextRun(from);
}

/** Latest occurrence strictly before `now` (searching back up to 8 days). */
export function previousOccurrence(a: Pick<AutomationRow, 'cron' | 'timezone'>, now = new Date()): Date | null {
  const c = new Cron(a.cron, { timezone: a.timezone, paused: true });
  let t = c.nextRun(new Date(now.getTime() - 8 * 86400000));
  let prev: Date | null = null;
  while (t && t.getTime() < now.getTime()) {
    prev = t;
    t = c.nextRun(t);
  }
  return prev;
}

function finishExecutionWhenTaskEnds(execId: string, taskId: string) {
  const off = onTaskUpdate((id) => {
    if (id !== taskId) return;
    const t = getTask(taskId);
    if (!t || !['succeeded', 'failed', 'cancelled'].includes(t.status)) return;
    getDb()
      .prepare('UPDATE automation_executions SET status = ?, summary_json = ?, error = ?, finished_at = ? WHERE id = ?')
      .run(t.status === 'succeeded' ? 'succeeded' : 'failed', JSON.stringify(t.result ?? null), t.error, nowIso(), execId);
    off();
  });
}

/** Runs an automation now. Records an execution row before anything else happens. */
export function executeAutomation(id: string, trigger: ExecutionRow['trigger'], scheduledFor: Date | null, actor = 'scheduler:nexus'): ExecutionRow {
  const a = getAutomation(id);
  const db = getDb();
  const execId = newId('exec');
  db.prepare('INSERT INTO automation_executions (id, automation_id, scheduled_for, trigger, status, started_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(execId, id, scheduledFor?.toISOString() ?? null, trigger, 'running', nowIso(), nowIso());
  try {
    const task = startTask({ agentId: AGENT_FOR_KIND[a.task_kind] ?? 'nexus-orchestrator', kind: a.task_kind, title: `${a.name} (${trigger})`, input: json(a.task_args_json, {}), createdBy: actor });
    db.prepare('UPDATE automation_executions SET task_id = ? WHERE id = ?').run(task.id, execId);
    finishExecutionWhenTaskEnds(execId, task.id);
    audit(actor, 'automation.executed', id, { trigger, execution: execId, task: task.id });
  } catch (err) {
    db.prepare("UPDATE automation_executions SET status = 'failed', error = ?, finished_at = ? WHERE id = ?").run((err as Error).message, nowIso(), execId);
    audit(actor, 'automation.executed', id, { trigger, error: (err as Error).message }, 'error');
  }
  return db.prepare('SELECT * FROM automation_executions WHERE id = ?').get(execId) as ExecutionRow;
}

/**
 * Called at backend start: if the latest scheduled time passed while no execution was recorded for it
 * (backend offline), record a "missed" execution. It is NOT run automatically — the user can retry.
 */
export function recordMissedRuns(now = new Date()): ExecutionRow[] {
  const db = getDb();
  const out: ExecutionRow[] = [];
  for (const a of db.prepare('SELECT * FROM automations WHERE enabled = 1').all() as AutomationRow[]) {
    const prev = previousOccurrence(a, now);
    if (!prev || prev.getTime() < new Date(a.created_at).getTime()) continue;
    const seen = db.prepare('SELECT id FROM automation_executions WHERE automation_id = ? AND (scheduled_for = ? OR (created_at >= ? AND trigger IN (\'schedule\',\'manual\',\'retry\')))').get(a.id, prev.toISOString(), prev.toISOString());
    if (seen) continue;
    const id = newId('exec');
    db.prepare("INSERT INTO automation_executions (id, automation_id, scheduled_for, trigger, status, error, created_at) VALUES (?, ?, ?, 'schedule', 'missed', ?, ?)").run(id, a.id, prev.toISOString(), 'Backend was not running at the scheduled time', nowIso());
    audit('scheduler:nexus', 'automation.missed', a.id, { scheduledFor: prev.toISOString() }, 'error');
    out.push(db.prepare('SELECT * FROM automation_executions WHERE id = ?').get(id) as ExecutionRow);
  }
  return out;
}

export function startScheduler(): void {
  stopScheduler();
  for (const a of getDb().prepare('SELECT * FROM automations WHERE enabled = 1').all() as AutomationRow[]) {
    const job = new Cron(a.cron, { timezone: a.timezone, protect: true, name: a.id }, () => {
      executeAutomation(a.id, 'schedule', job.currentRun() ?? new Date());
    });
    jobs.set(a.id, job);
  }
}

/** True only in the backend process whose cron jobs are live. */
export function schedulerActive(): boolean {
  return jobs.size > 0;
}

export function stopScheduler(): void {
  for (const j of jobs.values()) j.stop();
  jobs.clear();
}

export function updateAutomation(id: string, patch: { enabled?: boolean; cron?: string; timezone?: string }, actor: string): AutomationRow {
  const a = getAutomation(id);
  const cron = patch.cron ?? a.cron;
  const timezone = patch.timezone ?? a.timezone;
  try {
    new Cron(cron, { timezone, paused: true }).nextRun();
  } catch (err) {
    throw new Error(`Invalid schedule: ${(err as Error).message}`);
  }
  getDb().prepare('UPDATE automations SET cron = ?, timezone = ?, enabled = ?, updated_at = ? WHERE id = ?').run(cron, timezone, patch.enabled === undefined ? a.enabled : patch.enabled ? 1 : 0, nowIso(), id);
  audit(actor, 'automation.updated', id, patch);
  if (jobs.size || patch.enabled) startScheduler();
  return getAutomation(id);
}

export function listAutomations() {
  const db = getDb();
  return (db.prepare('SELECT * FROM automations ORDER BY name').all() as AutomationRow[]).map((a) => {
    const last = db.prepare("SELECT * FROM automation_executions WHERE automation_id = ? AND status != 'missed' ORDER BY created_at DESC LIMIT 1").get(a.id) as ExecutionRow | undefined;
    const executions = db.prepare('SELECT * FROM automation_executions WHERE automation_id = ? ORDER BY created_at DESC LIMIT 20').all(a.id) as ExecutionRow[];
    return {
      ...a,
      args: json(a.task_args_json, {}),
      nextRun: a.enabled ? nextOccurrence(a)?.toISOString() ?? null : null,
      scheduled: jobs.has(a.id),
      lastExecution: last ?? null,
      executions: executions.map((e) => ({ ...e, summary: json(e.summary_json, null) })),
    };
  });
}
