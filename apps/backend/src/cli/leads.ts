/**
 * Lead generation from the terminal (same pipeline as the app).
 *   npm run leads:run -- [--target 20] [--state California] [--city "San Diego"] [--industry Cafes]
 *   npm run leads:import -- <research.json>       validate + verify + dedupe + score + save a research file
 *   npm run leads:report -- [runId]               print a run's report
 *   npm run leads:status
 * If the backend is running, prefer the app: a CLI run and the backend must not research at the same time.
 */
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { closeDb, getDb } from '../../../../packages/database/index.js';
import { startTask, waitForTask, taskLogs, onTaskUpdate } from '../../../../packages/agent-orchestrator/tasks.js';
import { leadStats } from '../../../../packages/lead-generation/store.js';
import { listRuns } from '../../../../packages/lead-generation/run.js';
import { bootstrap } from '../bootstrap.js';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { target: { type: 'string' }, state: { type: 'string', multiple: true }, city: { type: 'string', multiple: true }, industry: { type: 'string', multiple: true }, batches: { type: 'string' } } });
bootstrap();

async function follow(taskId: string) {
  let printed = 0;
  const off = onTaskUpdate((id) => {
    if (id !== taskId) return;
    const logs = taskLogs(taskId);
    for (const l of logs.slice(printed)) console.log(`${l.level === 'step' ? '›' : l.level === 'error' ? '✗' : ' '} ${l.message}`);
    printed = logs.length;
  });
  // A research run can legitimately take hours; never give up on it (and never close the database under it)
  const t = await waitForTask(taskId, Number.MAX_SAFE_INTEGER);
  off();
  console.log(`\nTask ${t.status}${t.error ? `: ${t.error}` : ''}`);
  if (t.result_json) console.log(JSON.stringify(JSON.parse(t.result_json), null, 2));
}

const cmd = positionals[0];
try {
  if (cmd === 'run') {
    const task = startTask({
      agentId: 'lead-hunter',
      kind: 'leads.daily',
      title: 'Lead generation (CLI)',
      input: { target: Number(values.target ?? 20), states: values.state ?? [], cities: values.city ?? [], industries: values.industry ?? [], maxBatches: values.batches ? Number(values.batches) : undefined, kind: 'manual' },
      createdBy: `cli:${process.pid}`,
    });
    await follow(task.id);
  } else if (cmd === 'import') {
    const file = positionals[1];
    if (!file || !fs.existsSync(file)) throw new Error('Usage: npm run leads:import -- <research.json>');
    const task = startTask({ agentId: 'lead-hunter', kind: 'leads.import', title: `Import research ${file}`, input: { file }, createdBy: `cli:${process.pid}` });
    await follow(task.id);
  } else if (cmd === 'report') {
    const id = positionals[1] ?? listRuns(1)[0]?.id;
    const row = id ? (getDb().prepare('SELECT report_md_path FROM lead_runs WHERE id = ?').get(id) as { report_md_path: string | null } | undefined) : undefined;
    if (!row?.report_md_path) throw new Error('No report yet');
    console.log(fs.readFileSync(row.report_md_path, 'utf8'));
  } else if (cmd === 'status') {
    console.log(JSON.stringify({ stats: leadStats(), runs: listRuns(5).map((r) => ({ id: r.id, status: r.status, qualified: r.qualified, researched: r.researched })) }, null, 2));
  } else {
    throw new Error('Usage: npm run leads:<run|import|report|status>');
  }
} catch (err) {
  console.error(`✗ ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  closeDb();
}
