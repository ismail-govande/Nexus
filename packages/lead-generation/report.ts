import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, getConfig } from '../config/index.js';
import { getDb, json } from '../database/index.js';
import type { Target } from './coverage.js';
import { listLeads, type LeadFilters, type LeadRow } from './store.js';
import { csvEscape } from './util.js';

const CSV_COLUMNS: [string, (r: LeadRow) => unknown][] = [
  ['Business name', (r) => r.name],
  ['Industry', (r) => r.industry],
  ['Category', (r) => r.category],
  ['Country', (r) => r.country],
  ['State', (r) => r.state],
  ['City', (r) => r.city],
  ['Address', (r) => r.address],
  ['Phone', (r) => r.phone],
  ['Email', (r) => r.email],
  ['Instagram', (r) => r.instagram_url],
  ['Facebook', (r) => r.facebook_url],
  ['LinkedIn', (r) => r.linkedin_url],
  ['Google Maps', (r) => r.google_maps_url],
  ['Website status', (r) => r.website_status],
  ['Website URL (if any)', (r) => r.website_url],
  ['Lead list', (r) => r.list],
  ['CRM stage', (r) => r.stage],
  ['Score', (r) => r.score],
  ['Confidence', (r) => r.confidence],
  ['Opportunity', (r) => json<{ opportunity?: string }>(r.opportunity_json, {}).opportunity],
  ['Outreach angle', (r) => json<{ outreachAngle?: string }>(r.opportunity_json, {}).outreachAngle],
  ['Research date', (r) => r.research_date],
  ['Sources', (r) => (getDb().prepare('SELECT url FROM lead_sources WHERE business_id = ?').all(r.id) as { url: string }[]).map((s) => s.url).join(' | ')],
];

export function leadsToCsv(rows: LeadRow[]): string {
  return [CSV_COLUMNS.map((c) => csvEscape(c[0])).join(','), ...rows.map((r) => CSV_COLUMNS.map(([, f]) => csvEscape(f(r))).join(','))].join('\n') + '\n';
}

export function exportCsv(filters: LeadFilters, name = 'leads'): string {
  const dir = ensureDir(getConfig().paths.exports);
  const file = path.join(dir, `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`);
  fs.writeFileSync(file, leadsToCsv(listLeads(filters)));
  return file;
}

type RunRow = {
  id: string;
  kind: string;
  run_date: string;
  timezone: string;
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
  errors_json: string;
  started_at: string;
  finished_at: string | null;
};

/** Daily report: Markdown for humans, JSON for agents, CSV of the qualified list. */
export function writeRunReport(runId: string, covered: Target[], limitations: string[]) {
  const db = getDb();
  const run = db.prepare('SELECT * FROM lead_runs WHERE id = ?').get(runId) as RunRow;
  const qualified = listLeads({ runId, list: 'primary' });
  const all = db.prepare("SELECT b.name, b.city, b.state, b.country, b.industry, b.website_status, b.website_url, l.list FROM businesses b JOIN leads l ON l.business_id = b.id WHERE b.run_id = ?").all(runId) as { name: string; city: string; state: string; country: string; industry: string; website_status: string; website_url: string | null; list: string }[];
  const dupes = db.prepare("SELECT normalized_name, city, reason FROM research_history WHERE run_id = ? AND outcome = 'duplicate'").all(runId) as { normalized_name: string; city: string; reason: string }[];
  const invalid = db.prepare("SELECT normalized_name, city, reason FROM research_history WHERE run_id = ? AND outcome = 'invalid'").all(runId) as { normalized_name: string; city: string; reason: string }[];
  const sources = db.prepare("SELECT DISTINCT s.url FROM lead_sources s JOIN businesses b ON b.id = s.business_id JOIN leads l ON l.business_id = b.id WHERE b.run_id = ? AND l.list = 'primary'").all(runId) as { url: string }[];
  const uniq = <T,>(xs: T[]) => [...new Set(xs)];
  const countries = uniq([...covered.map((t) => t.country), ...all.map((a) => a.country)]);
  const states = uniq([...covered.map((t) => t.state), ...all.map((a) => a.state)].filter(Boolean));
  const cities = uniq([...covered.map((t) => `${t.city}, ${t.state}`), ...all.map((a) => `${a.city}, ${a.state}`)].filter((x) => !x.startsWith('null')));
  const industries = uniq([...covered.map((t) => t.industry), ...all.map((a) => a.industry)]);
  const top = qualified.slice(0, 10);

  const md = [
    `# NEXUS daily lead report — ${run.run_date}`,
    '',
    `Run \`${run.id}\` · ${run.kind} · status **${run.status}** · provider ${run.provider} · timezone ${run.timezone}`,
    `Started ${run.started_at}${run.finished_at ? ` · finished ${run.finished_at}` : ''}`,
    '',
    '## Summary',
    '',
    '| Metric | Count |',
    '|---|---|',
    `| Daily target | ${run.target} |`,
    `| **Qualified leads (no official website found)** | **${run.qualified}** |`,
    `| — No website found | ${run.no_website} |`,
    `| — Social-media only | ${run.social_only} |`,
    `| Businesses researched | ${run.researched} |`,
    `| Excluded: official website exists | ${run.excluded_website} |`,
    `| Uncertain (not counted) | ${run.uncertain} |`,
    `| Duplicates removed | ${run.duplicates} |`,
    `| Rejected (incomplete evidence) | ${run.rejected_invalid} |`,
    `| Research batches | ${run.batches} |`,
    '',
    run.qualified < run.target ? `> Only ${run.qualified} of ${run.target} could be genuinely verified. The list was not padded with uncertain or invented businesses.\n` : '',
    `**Countries:** ${countries.join(', ') || '—'}  `,
    `**States:** ${states.join(', ') || '—'}  `,
    `**Cities:** ${cities.join('; ') || '—'}  `,
    `**Industries:** ${industries.join(', ') || '—'}`,
    '',
    '## Top opportunities',
    '',
    ...(top.length
      ? top.map((r, i) => {
          const o = json<{ opportunity?: string; outreachAngle?: string }>(r.opportunity_json, {});
          return `${i + 1}. **${r.name}** — ${r.industry}, ${r.city}, ${r.state} · score ${r.score} · ${r.website_status === 'SOCIAL_MEDIA_ONLY' ? 'social-media only' : 'no website found'}\n   - Phone: ${r.phone ?? '—'} · Instagram: ${r.instagram_url ?? '—'}\n   - Opportunity: ${o.opportunity ?? '—'}\n   - Suggested angle: ${o.outreachAngle ?? '—'}`;
        })
      : ['_No qualified leads in this run._']),
    '',
    '## Recommended next actions',
    '',
    '- Open each qualified lead in NEXUS → Lead Database and review its sources before any outreach.',
    '- Use "Prepare outreach" only after reviewing; every message or call needs your explicit approval (Phase 4).',
    '- Spot-check the "uncertain" list manually — they are kept out of the daily count on purpose.',
    '',
    '## Excluded — official website found',
    '',
    ...(all.filter((a) => a.list === 'excluded').map((a) => `- ${a.name} (${a.city}) — ${a.website_url ?? 'website found'}`) || []),
    all.some((a) => a.list === 'excluded') ? '' : '_None_',
    '',
    '## Uncertain (not counted)',
    '',
    ...all.filter((a) => a.list === 'uncertain').map((a) => `- ${a.name} (${a.city})`),
    all.some((a) => a.list === 'uncertain') ? '' : '_None_',
    '',
    '## Duplicates and rejected candidates',
    '',
    ...dupes.map((d) => `- duplicate: ${d.normalized_name} (${d.city}) — ${d.reason}`),
    ...invalid.map((d) => `- rejected: ${d.normalized_name} (${d.city ?? '?'}) — ${d.reason}`),
    dupes.length || invalid.length ? '' : '_None_',
    '',
    '## Research sources (qualified leads)',
    '',
    ...sources.map((s) => `- ${s.url}`),
    '',
    limitations.length ? `## Research limitations\n\n${limitations.map((l) => `- ${l}`).join('\n')}\n` : '',
    json<string[]>(run.errors_json, []).length ? `## Errors\n\n${json<string[]>(run.errors_json, []).map((e) => `- ${e}`).join('\n')}\n` : '',
  ].join('\n');

  const dir = ensureDir(path.join(getConfig().paths.reports, run.run_date));
  const base = path.join(dir, `lead-report-${run.id}`);
  fs.writeFileSync(`${base}.md`, md);
  fs.writeFileSync(`${base}.json`, JSON.stringify({ run: { ...run, errors: json(run.errors_json, []) }, countries, states, cities, industries, top: top.map((r) => ({ id: r.id, name: r.name, city: r.city, state: r.state, score: r.score })), qualified: qualified.map((r) => r.id), limitations }, null, 2));
  fs.writeFileSync(`${base}.csv`, leadsToCsv(qualified));
  db.prepare('UPDATE lead_runs SET report_md_path = ?, report_json_path = ?, csv_path = ? WHERE id = ?').run(`${base}.md`, `${base}.json`, `${base}.csv`, runId);
  return { mdPath: `${base}.md`, jsonPath: `${base}.json`, csvPath: `${base}.csv`, markdown: md };
}
