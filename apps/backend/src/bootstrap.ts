import { registerExecutor, reapOrphanedTasks as reapTasks } from '../../../packages/agent-orchestrator/tasks.js';
import { importResearch, reapOrphanedLeadRuns, runLeadGeneration } from '../../../packages/lead-generation/run.js';
import { ensureDefaultAutomations } from '../../../packages/automation/scheduler.js';
import { getDb } from '../../../packages/database/index.js';

/** Registers task executors and seeds defaults. Safe to call more than once. */
export function bootstrap(): void {
  getDb();
  registerExecutor('leads.daily', (input, ctx) => runLeadGeneration(input, ctx));
  registerExecutor('leads.import', (input, ctx) => importResearch(String((input as { file: string }).file), ctx));
  ensureDefaultAutomations();
}

/** Startup clean-up: close tasks and lead runs whose process is gone (live CLI runs are left alone). */
export function reapOrphanedTasks(): number {
  const n = reapTasks();
  reapOrphanedLeadRuns();
  return n;
}
