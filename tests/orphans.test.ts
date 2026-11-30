import { spawn, spawnSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';
import { useTempData } from './helpers.js';

useTempData();
const { getDb } = await import('../packages/database/index.js');
const T = await import('../packages/agent-orchestrator/tasks.js');
const R = await import('../packages/lead-generation/run.js');

const db = () => getDb();
const now = new Date().toISOString();

function insertTask(id: string, createdBy: string, kind = 'leads.daily') {
  db()
    .prepare("INSERT INTO agent_tasks (id, agent_id, kind, title, input_json, status, created_by, created_at, started_at) VALUES (?, 'lead-hunter', ?, 'fixture', '{}', 'running', ?, ?, ?)")
    .run(id, kind, createdBy, now, now);
}
function insertRun(id: string, taskId: string | null) {
  db()
    .prepare("INSERT INTO lead_runs (id, kind, run_date, timezone, target, status, provider, request_json, task_id, started_at) VALUES (?, 'manual', '2026-01-01', 'Asia/Kolkata', 20, 'running', 'pending', '{}', ?, ?)")
    .run(id, taskId, now);
}
const status = (table: string, id: string) => (db().prepare(`SELECT status FROM ${table} WHERE id = ?`).get(id) as { status: string }).status;

// A real process that is alive for the test, and a pid that is certainly dead.
const alive = spawn('sleep', ['60'], { stdio: 'ignore' });
const deadPid = spawnSync('true').pid as number;
afterAll(() => alive.kill());

describe('orphaned tasks and lead runs', () => {
  it('closes a task whose owner process is gone, and the run that belonged to it', () => {
    getDb();
    insertTask('task_dead_cli', `cli:${deadPid}`);
    insertRun('run_dead', 'task_dead_cli');
    insertTask('task_dead_backend', 'user:u1', 'leads.import');
    expect(T.reapOrphanedTasks()).toBe(2);
    expect(status('agent_tasks', 'task_dead_cli')).toBe('failed');
    expect(status('agent_tasks', 'task_dead_backend')).toBe('failed');
    // Run rows are closed by the lead-generation reaper (also invoked before every new run)
    expect(R.reapOrphanedLeadRuns()).toBe(1);
    expect(status('lead_runs', 'run_dead')).toBe('failed');
    const run = db().prepare('SELECT errors_json, finished_at FROM lead_runs WHERE id = ?').get('run_dead') as { errors_json: string; finished_at: string };
    expect(run.finished_at).toBeTruthy();
    expect(JSON.parse(run.errors_json)[0]).toMatch(/interrupted/i);
  });

  it('leaves a task alone while its CLI process is still alive', () => {
    insertTask('task_live_cli', `cli:${alive.pid}`, 'leads.import');
    insertRun('run_live', 'task_live_cli');
    expect(T.reapOrphanedTasks()).toBe(0);
    expect(R.reapOrphanedLeadRuns()).toBe(0);
    expect(status('agent_tasks', 'task_live_cli')).toBe('running');
    expect(status('lead_runs', 'run_live')).toBe('running');
    // …and once that process ends, the same call closes it
    alive.kill();
  });

  it('closes a run row with no task at all', () => {
    insertRun('run_no_task', null);
    expect(R.reapOrphanedLeadRuns()).toBeGreaterThanOrEqual(1);
    expect(status('lead_runs', 'run_no_task')).toBe('failed');
  });

  it('a dead owner no longer blocks a new task of the same kind', async () => {
    insertTask('task_ghost', `cli:${deadPid}`, 'test.noop');
    T.registerExecutor('test.noop', async () => ({ ok: true }));
    const t = T.startTask({ agentId: 'nexus-orchestrator', kind: 'test.noop', title: 'after ghost', input: {}, createdBy: 'user:u1' });
    expect((await T.waitForTask(t.id, 5000)).status).toBe('succeeded');
    expect(status('agent_tasks', 'task_ghost')).toBe('failed');
  });

  it('still refuses a second task while one is genuinely running in this process', async () => {
    let release!: () => void;
    T.registerExecutor('test.hold', () => new Promise((r) => (release = () => r(null))));
    const first = T.startTask({ agentId: 'nexus-orchestrator', kind: 'test.hold', title: 'holds', input: {}, createdBy: 'user:u1' });
    await new Promise((r) => setTimeout(r, 20));
    expect(() => T.startTask({ agentId: 'nexus-orchestrator', kind: 'test.hold', title: 'second', input: {}, createdBy: 'user:u1' })).toThrow(/already running/);
    release();
    await T.waitForTask(first.id, 5000);
  });
});
