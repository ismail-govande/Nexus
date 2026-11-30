import fs from 'node:fs';
import { z } from 'zod';
import { getConfig, dateInTz, nowIso } from '../config/index.js';
import { getDb, json, newId } from '../database/index.js';
import type { TaskContext } from '../agent-orchestrator/tasks.js';
import { chooseTargets, recordCoverage, type Target } from './coverage.js';
import { researchBatch } from './hunter.js';
import { ingestCandidate, knownNamesFor, type IngestOutcome } from './store.js';
import { writeRunReport } from './report.js';
import type { Net } from './verifier.js';
import { formatZod } from './util.js';

export const RunRequest = z.object({
  target: z.number().int().min(1).max(100).default(20),
  country: z.string().default('United States'),
  states: z.array(z.string()).default([]),
  cities: z.array(z.string()).default([]),
  industries: z.array(z.string()).default([]),
  includeSecondary: z.boolean().default(false),
  maxBatches: z.number().int().min(1).max(30).optional(),
  perBatch: z.number().int().min(3).max(12).default(8),
  kind: z.enum(['daily', 'manual']).default('manual'),
});
export type RunRequest = z.infer<typeof RunRequest>;

type Counters = { researched: number; qualified: number; no_website: number; social_only: number; excluded_website: number; uncertain: number; duplicates: number; rejected_invalid: number; batches: number };

/**
 * A run row still saying "running" whose task is no longer queued/running was cut off (terminal closed, process
 * killed, backend restarted). Close it as failed with the real reason so the record is true. Leads already
 * saved by earlier batches of that run stay in the CRM; nothing is invented to fill the gap.
 */
export function reapOrphanedLeadRuns(): number {
  const db = getDb();
  const rows = db
    .prepare("SELECT id, errors_json FROM lead_runs WHERE status = 'running' AND (task_id IS NULL OR task_id NOT IN (SELECT id FROM agent_tasks WHERE status IN ('queued','running')))")
    .all() as { id: string; errors_json: string }[];
  for (const r of rows) {
    const errors = json<string[]>(r.errors_json, []);
    errors.push('Interrupted: the process running this research ended before it finished. Results of the batch in progress were not saved.');
    db.prepare("UPDATE lead_runs SET status = 'failed', errors_json = ?, finished_at = ? WHERE id = ? AND status = 'running'").run(JSON.stringify(errors), nowIso(), r.id);
  }
  return rows.length;
}

function createRun(kind: 'daily' | 'manual' | 'import', target: number, provider: string, request: unknown, taskId: string | null): string {
  reapOrphanedLeadRuns();
  const id = newId('run');
  getDb()
    .prepare('INSERT INTO lead_runs (id, kind, run_date, timezone, target, status, provider, request_json, task_id, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, kind, dateInTz(), getConfig().timezone, target, 'running', provider, JSON.stringify(request), taskId, nowIso());
  return id;
}

function applyOutcome(c: Counters, o: IngestOutcome) {
  c.researched++;
  if (o.outcome === 'qualified') {
    c.qualified++;
    if (o.status === 'SOCIAL_MEDIA_ONLY') c.social_only++;
    else c.no_website++;
  } else if (o.outcome === 'excluded_website') c.excluded_website++;
  else if (o.outcome === 'uncertain') c.uncertain++;
  else if (o.outcome === 'duplicate') c.duplicates++;
  else c.rejected_invalid++;
}

function saveCounters(runId: string, c: Counters, errors: string[], status?: string) {
  getDb()
    .prepare(
      `UPDATE lead_runs SET researched = ?, qualified = ?, no_website = ?, social_only = ?, excluded_website = ?, uncertain = ?, duplicates = ?, rejected_invalid = ?, batches = ?, errors_json = ?
       ${status ? ', status = ?, finished_at = ?' : ''} WHERE id = ?`,
    )
    .run(c.researched, c.qualified, c.no_website, c.social_only, c.excluded_website, c.uncertain, c.duplicates, c.rejected_invalid, c.batches, JSON.stringify(errors), ...(status ? [status, nowIso()] : []), runId);
}

/**
 * The daily lead generation workflow. Researches target markets in batches until `target` leads are
 * genuinely qualified or the batch budget runs out. Never pads the result: the report states the real count.
 */
export async function runLeadGeneration(input: unknown, ctx: TaskContext, deps: { net?: Net } = {}) {
  const parsed = RunRequest.safeParse(input ?? {});
  if (!parsed.success) throw new Error(`Invalid request: ${formatZod(parsed.error).join('; ')}`);
  const req = parsed.data;
  const cfg = getConfig();
  const maxBatches = req.maxBatches ?? cfg.leads.maxBatches;
  ctx.log(`Date ${dateInTz()} (${cfg.timezone}). Target ${req.target} qualified businesses without an identified official website, ${req.country} first.`, 'step');

  const db = getDb();
  const existing = (db.prepare("SELECT COUNT(*) n FROM leads WHERE list = 'primary'").get() as { n: number }).n;
  const history = (db.prepare('SELECT COUNT(*) n FROM research_history').get() as { n: number }).n;
  ctx.log(`Loaded CRM: ${existing} qualified leads on file, ${history} businesses researched before (never repeated).`, 'step');

  const runId = createRun(req.kind, req.target, 'pending', req, ctx.taskId);
  const counters: Counters = { researched: 0, qualified: 0, no_website: 0, social_only: 0, excluded_website: 0, uncertain: 0, duplicates: 0, rejected_invalid: 0, batches: 0 };
  const errors: string[] = [];
  const limitations: string[] = [];
  const covered: Target[] = [];
  const usedCities: string[] = [];
  let provider = 'unknown';
  let attempts = 0; // batches started (the budget); counters.batches only counts batches that returned results

  try {
    while (counters.qualified < req.target && attempts < maxBatches) {
      if (ctx.signal.aborted) throw new Error('Cancelled');
      const [t] = chooseTargets(1, { country: req.country, states: req.states, cities: req.cities, industries: req.industries, includeSecondary: req.includeSecondary, avoidCities: usedCities });
      if (!t) {
        ctx.log('No more target markets match the filters.', 'warn');
        break;
      }
      usedCities.push(t.city);
      attempts++;
      const need = req.target - counters.qualified;
      ctx.log(`Batch ${attempts}/${maxBatches}: ${t.industry} in ${t.city}, ${t.state} (${t.country}) — need ${need} more.`, 'step');
      ctx.progress(counters.qualified / req.target, `Batch ${attempts}: ${t.industry} · ${t.city}`);
      let batch;
      try {
        batch = await researchBatch(t, req.perBatch, knownNamesFor(t.city), { onProgress: (s) => ctx.log(s), signal: ctx.signal });
      } catch (err) {
        const msg = (err as Error).message;
        errors.push(`${t.city}/${t.industry}: ${msg}`);
        ctx.log(`Research failed: ${msg}`, 'error');
        if (/not connected|not signed in|credentials|authentication/i.test(msg)) throw err;
        // A usage/rate limit will fail every following batch too: stop now instead of burning through the markets
        if (/hit your .{0,20}limit|session limit|usage limit|rate.?limit|quota|credit balance/i.test(msg)) throw new Error(`Stopped: Claude usage limit reached (${msg}). ${counters.batches} batch(es) had completed; their leads are saved. Run again after the limit resets.`);
        continue;
      }
      counters.batches++;
      provider = batch.provider;
      limitations.push(...(batch.data.limitations ?? []).map((l) => `${t.city}: ${l}`));
      ctx.log(`Researcher returned ${batch.data.candidates.length} candidates (${batch.searches ?? '?'} searches, ${batch.fetches ?? '?'} pages). Verifying independently…`);
      let qualifiedHere = 0;
      for (const cand of batch.data.candidates) {
        const o = await ingestCandidate(cand, { runId, provider: batch.provider, actor: 'agent:lead-hunter', net: deps.net });
        applyOutcome(counters, o);
        if (o.outcome === 'qualified') qualifiedHere++;
        ctx.log(
          o.outcome === 'qualified'
            ? `✓ QUALIFIED ${o.name} (${o.city}) — ${o.status}, score ${o.score}`
            : o.outcome === 'excluded_website'
              ? `✗ excluded ${o.name} — official website found`
              : o.outcome === 'duplicate'
                ? `= duplicate ${o.name} (${o.reason})`
                : o.outcome === 'uncertain'
                  ? `? uncertain ${o.name} — ${o.problems.join('; ') || 'insufficient evidence'}`
                  : `! rejected ${o.name} — ${o.problems.slice(0, 2).join('; ')}`,
          o.outcome === 'qualified' ? 'step' : 'info',
        );
        ctx.progress(Math.min(1, counters.qualified / req.target), `${counters.qualified}/${req.target} qualified`);
      }
      recordCoverage(t, qualifiedHere);
      covered.push(t);
      db.prepare('UPDATE lead_runs SET provider = ? WHERE id = ?').run(provider, runId);
      saveCounters(runId, counters, errors);
    }
    const status = counters.qualified >= req.target ? 'succeeded' : counters.batches === 0 ? 'failed' : 'partial';
    saveCounters(runId, counters, errors, status);
    const failed = attempts - counters.batches;
    if (status !== 'succeeded') ctx.log(`Stopped with ${counters.qualified}/${req.target} genuinely qualified leads: ${counters.batches} of ${attempts} batches returned results${failed ? ` (${failed} failed, see errors)` : ''}, batch budget ${maxBatches}. The target was not padded.`, 'warn');
  } catch (err) {
    saveCounters(runId, counters, [...errors, (err as Error).message], ctx.signal.aborted ? 'cancelled' : 'failed');
    writeRunReport(runId, covered, limitations);
    throw err;
  }
  const report = writeRunReport(runId, covered, limitations);
  ctx.log(`Report written: ${report.mdPath}`, 'step');
  return { runId, ...counters, target: req.target, report: report.mdPath, csv: report.csvPath };
}

/**
 * Imports a research file produced outside the scheduler (for example by a NEXUS research session
 * in Claude Code). Goes through exactly the same validation, verification, dedupe and scoring.
 */
export async function importResearch(file: string, ctx: TaskContext, deps: { net?: Net; provider?: string } = {}) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8')) as { candidates?: unknown[]; limitations?: string[]; targets?: Target[]; provider?: string; target?: number };
  if (!Array.isArray(data.candidates)) throw new Error('File must contain a "candidates" array');
  const provider = deps.provider ?? data.provider ?? 'research-import';
  const runId = createRun('import', data.target ?? 20, provider, { file }, ctx.taskId);
  const counters: Counters = { researched: 0, qualified: 0, no_website: 0, social_only: 0, excluded_website: 0, uncertain: 0, duplicates: 0, rejected_invalid: 0, batches: 1 };
  ctx.log(`Importing ${data.candidates.length} researched candidates from ${file}`, 'step');
  for (const cand of data.candidates) {
    const o = await ingestCandidate(cand, { runId, provider, actor: 'agent:lead-hunter', net: deps.net });
    applyOutcome(counters, o);
    ctx.log(o.outcome === 'qualified' ? `✓ QUALIFIED ${o.name} (${o.city}) — score ${o.score}` : `${o.outcome}: ${o.name}${'problems' in o && o.problems.length ? ` — ${o.problems.join('; ')}` : ''}`, o.outcome === 'qualified' ? 'step' : 'info');
    ctx.progress(counters.researched / data.candidates.length);
  }
  const targets = data.targets ?? [];
  for (const t of targets) recordCoverage(t, 0);
  saveCounters(runId, counters, [], counters.qualified >= (data.target ?? 20) ? 'succeeded' : 'partial');
  const report = writeRunReport(runId, targets, data.limitations ?? []);
  return { runId, ...counters, report: report.mdPath, csv: report.csvPath };
}

export type LeadRunRow = {
  id: string;
  kind: string;
  run_date: string;
  target: number;
  status: string;
  provider: string;
  researched: number;
  qualified: number;
  no_website: number;
  social_only: number;
  excluded_website: number;
  uncertain: number;
  duplicates: number;
  rejected_invalid: number;
  batches: number;
  task_id: string | null;
  report_md_path: string | null;
  csv_path: string | null;
  errors_json: string;
  started_at: string;
  finished_at: string | null;
};

export function listRuns(limit = 30) {
  return (getDb().prepare('SELECT * FROM lead_runs ORDER BY started_at DESC LIMIT ?').all(limit) as LeadRunRow[]).map((r) => ({ ...r, errors: json<string[]>(r.errors_json, []) }));
}
