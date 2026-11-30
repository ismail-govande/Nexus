import { getDb, json, newId } from '../database/index.js';
import { nowIso } from '../config/index.js';
import type { TaskStatus } from '../shared-types/index.js';

export type TaskRow = {
  id: string;
  agent_id: string;
  kind: string;
  title: string;
  input_json: string;
  status: TaskStatus;
  progress: number;
  progress_label: string | null;
  result_json: string | null;
  error: string | null;
  conversation_id: string | null;
  created_by: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
};

export type TaskContext = {
  taskId: string;
  signal: AbortSignal;
  log: (message: string, level?: 'info' | 'warn' | 'error' | 'step') => void;
  progress: (fraction: number, label?: string) => void;
};

type Executor = (input: unknown, ctx: TaskContext) => Promise<unknown>;
const executors = new Map<string, Executor>();
const controllers = new Map<string, AbortController>();
type Listener = (taskId: string) => void;
const listeners = new Set<Listener>();

export function registerExecutor(kind: string, fn: Executor): void {
  executors.set(kind, fn);
}
export function onTaskUpdate(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const notify = (id: string) => listeners.forEach((l) => l(id));

export function getTask(id: string): (TaskRow & { input: unknown; result: unknown }) | undefined {
  const row = getDb().prepare('SELECT * FROM agent_tasks WHERE id = ?').get(id) as TaskRow | undefined;
  return row ? { ...row, input: json(row.input_json, null), result: json(row.result_json, null) } : undefined;
}

export function taskLogs(id: string, limit = 400) {
  return getDb().prepare('SELECT at, level, message FROM agent_task_logs WHERE task_id = ? ORDER BY id DESC LIMIT ?').all(id, limit).reverse() as { at: string; level: string; message: string }[];
}

export function listTasks(limit = 50): TaskRow[] {
  return getDb().prepare('SELECT * FROM agent_tasks ORDER BY created_at DESC LIMIT ?').all(limit) as TaskRow[];
}

/**
 * Persists a task and runs its executor in the background of this process. The returned row is the
 * queued task; progress, logs and the result are written to the database as it runs.
 */
export function startTask(opts: { agentId: string; kind: string; title: string; input: unknown; createdBy: string; conversationId?: string | null }): TaskRow {
  const exec = executors.get(opts.kind);
  if (!exec) throw new Error(`No executor registered for ${opts.kind}`);
  const db = getDb();
  reapOrphanedTasks(); // a dead owner must not block a new run (e.g. tomorrow's scheduled one)
  const running = db.prepare("SELECT id FROM agent_tasks WHERE kind = ? AND status IN ('queued','running')").get(opts.kind) as { id: string } | undefined;
  if (running) throw new Error(`A ${opts.kind} task is already running (${running.id})`);
  const id = newId('task');
  db.prepare('INSERT INTO agent_tasks (id, agent_id, kind, title, input_json, status, conversation_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    id,
    opts.agentId,
    opts.kind,
    opts.title,
    JSON.stringify(opts.input ?? {}),
    'queued',
    opts.conversationId ?? null,
    opts.createdBy,
    nowIso(),
  );
  const controller = new AbortController();
  controllers.set(id, controller);
  const ctx: TaskContext = {
    taskId: id,
    signal: controller.signal,
    log: (message, level = 'info') => {
      db.prepare('INSERT INTO agent_task_logs (task_id, at, level, message) VALUES (?, ?, ?, ?)').run(id, nowIso(), level, message.slice(0, 2000));
      notify(id);
    },
    progress: (fraction, label) => {
      db.prepare('UPDATE agent_tasks SET progress = ?, progress_label = COALESCE(?, progress_label) WHERE id = ?').run(Math.max(0, Math.min(1, fraction)), label ?? null, id);
      notify(id);
    },
  };
  queueMicrotask(async () => {
    db.prepare("UPDATE agent_tasks SET status = 'running', started_at = ? WHERE id = ?").run(nowIso(), id);
    notify(id);
    try {
      const result = await exec(opts.input, ctx);
      const status: TaskStatus = controller.signal.aborted ? 'cancelled' : 'succeeded';
      db.prepare('UPDATE agent_tasks SET status = ?, progress = 1, result_json = ?, finished_at = ? WHERE id = ?').run(status, JSON.stringify(result ?? null), nowIso(), id);
    } catch (err) {
      const status: TaskStatus = controller.signal.aborted ? 'cancelled' : 'failed';
      db.prepare('UPDATE agent_tasks SET status = ?, error = ?, finished_at = ? WHERE id = ?').run(status, (err as Error).message.slice(0, 2000), nowIso(), id);
      ctx.log((err as Error).message, 'error');
    } finally {
      controllers.delete(id);
      notify(id);
    }
  });
  return getDb().prepare('SELECT * FROM agent_tasks WHERE id = ?').get(id) as TaskRow;
}

export function cancelTask(id: string): boolean {
  const c = controllers.get(id);
  if (!c) return false;
  c.abort();
  return true;
}

/**
 * Is the process that owns this task still alive? A task owned by this process is in `controllers`.
 * A CLI task records its pid in `created_by` ("cli:1234") so a different process (the backend) can tell
 * a live CLI run from one whose terminal was closed. Anything else belongs to a backend that is gone.
 */
function taskOwnerAlive(t: { id: string; created_by: string }): boolean {
  if (controllers.has(t.id)) return true;
  const m = /^cli:(\d+)$/.exec(t.created_by);
  if (!m || Number(m[1]) === process.pid) return false;
  try {
    process.kill(Number(m[1]), 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * A task row that says queued/running but has no living owner can never finish (backend restarted, terminal
 * closed, process killed). Mark it failed so the record is true and it stops blocking new runs.
 * Safe to call at any time: tasks running in this process or in a live CLI process are left alone.
 */
export function reapOrphanedTasks(): number {
  const db = getDb();
  const rows = db.prepare("SELECT id, created_by FROM agent_tasks WHERE status IN ('queued','running')").all() as { id: string; created_by: string }[];
  let n = 0;
  for (const t of rows) {
    if (taskOwnerAlive(t)) continue;
    n += db.prepare("UPDATE agent_tasks SET status = 'failed', error = 'The process running this task ended before it finished', finished_at = ? WHERE id = ? AND status IN ('queued','running')").run(nowIso(), t.id).changes;
  }
  return n;
}

/** Wait for a task to finish (tests, CLI). */
export async function waitForTask(id: string, timeoutMs = 60 * 60 * 1000): Promise<TaskRow> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const t = getDb().prepare('SELECT * FROM agent_tasks WHERE id = ?').get(id) as TaskRow;
    if (['succeeded', 'failed', 'cancelled'].includes(t.status)) return t;
    if (Date.now() > end) throw new Error('Timed out waiting for task');
    await new Promise((r) => setTimeout(r, 250));
  }
}
