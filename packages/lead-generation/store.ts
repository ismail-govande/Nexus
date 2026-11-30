import { getDb, json, newId } from '../database/index.js';
import { dateInTz, nowIso } from '../config/index.js';
import { normalizeCity, normalizeName, phoneDigits, hostOf } from './normalize.js';
import { isNotFound, LeadCandidate, NOT_FOUND, NOT_PROVIDED } from './schema.js';
import { scoreCandidate } from './scoring.js';
import { verifyCandidate, type Net, type Verdict } from './verifier.js';

export type IngestOutcome =
  | { outcome: 'qualified' | 'uncertain' | 'excluded_website'; businessId: string; name: string; city: string; score: number; status: string; problems: string[] }
  | { outcome: 'duplicate'; name: string; city: string; duplicateOf: string; reason: string }
  | { outcome: 'invalid'; name: string; city: string; problems: string[] };

type BizRow = { id: string; name: string; normalized_name: string; city: string | null; phone_digits: string | null; instagram_url: string | null; facebook_url: string | null };

const v = (s: string | null | undefined) => (isNotFound(s) ? null : (s as string).trim());

/** Duplicate if same normalised name in the same city, or same phone number, or same social profile. */
export function findDuplicate(c: Pick<LeadCandidate, 'name' | 'city' | 'phone' | 'instagramUrl' | 'facebookUrl'>): { id: string; reason: string } | null {
  const db = getDb();
  const n = normalizeName(c.name);
  const city = normalizeCity(c.city);
  const rows = db.prepare('SELECT id, name, normalized_name, city, phone_digits, instagram_url, facebook_url FROM businesses').all() as BizRow[];
  const digits = phoneDigits(c.phone);
  const ig = (v(c.instagramUrl) ?? '').toLowerCase().replace(/\/+$/, '').replace(/\?.*$/, '');
  const fb = (v(c.facebookUrl) ?? '').toLowerCase().replace(/\/+$/, '').replace(/\?.*$/, '');
  for (const r of rows) {
    if (r.normalized_name === n && normalizeCity(r.city) === city) return { id: r.id, reason: 'same name and city' };
    if (digits && r.phone_digits === digits) return { id: r.id, reason: 'same phone number' };
    if (ig && (r.instagram_url ?? '').toLowerCase().replace(/\/+$/, '').replace(/\?.*$/, '') === ig) return { id: r.id, reason: 'same Instagram profile' };
    if (fb && (r.facebook_url ?? '').toLowerCase().replace(/\/+$/, '').replace(/\?.*$/, '') === fb) return { id: r.id, reason: 'same Facebook page' };
  }
  return null;
}

/**
 * Names already researched for a city — given to the researcher so it doesn't repeat them. Candidates that
 * failed validation were never saved, so they are not "researched" and may be returned again.
 */
export function knownNamesFor(city: string, limit = 80): string[] {
  const rows = getDb().prepare("SELECT DISTINCT normalized_name FROM research_history WHERE lower(city) = lower(?) AND outcome != 'invalid' ORDER BY at DESC LIMIT ?").all(city, limit) as { normalized_name: string }[];
  return rows.map((r) => r.normalized_name);
}

function history(c: { name: string; city?: string | null; state?: string | null; country?: string | null; industry?: string | null }, outcome: string, reason: string | null, businessId: string | null, runId: string | null) {
  getDb()
    .prepare('INSERT INTO research_history (id, normalized_name, city, state, country, industry, outcome, reason, business_id, run_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(newId('hist'), normalizeName(c.name), c.city ?? null, c.state ?? null, c.country ?? 'United States', c.industry ?? null, outcome, reason, businessId, runId, nowIso());
}

/** Validate → dedupe → independent verification → score → save. Every candidate is recorded in research history. */
export async function ingestCandidate(raw: unknown, ctx: { runId: string | null; provider: string; actor: string; net?: Net }): Promise<IngestOutcome> {
  const name = String((raw as { name?: unknown })?.name ?? '(unnamed)');
  const city = String((raw as { city?: unknown })?.city ?? '');
  const parsed = LeadCandidate.safeParse(raw);
  if (!parsed.success) {
    // Include what was actually received so a rejection can be diagnosed (the raw candidate is not stored)
    const problems = parsed.error.issues.map((i) => {
      const got = i.path.reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<PropertyKey, unknown>)[k] : undefined), raw);
      const shown = got === undefined ? 'missing' : JSON.stringify(got)?.slice(0, 60);
      return `${i.path.length ? i.path.map(String).join('.') + ': ' : ''}${i.message} (got ${shown})`;
    });
    history({ name, city }, 'invalid', problems.slice(0, 3).join('; '), null, ctx.runId);
    return { outcome: 'invalid', name, city, problems };
  }
  const c = parsed.data;
  const o = c.opportunity;
  if ([o.whyWebsite, o.opportunity, o.outreachAngle].includes(NOT_PROVIDED) && !c.missing.some((m) => /opportunity analysis/i.test(m))) c.missing.push('Opportunity analysis (not provided by the researcher)');
  const dup = findDuplicate(c);
  if (dup) {
    history(c, 'duplicate', dup.reason, dup.id, ctx.runId);
    return { outcome: 'duplicate', name: c.name, city: c.city, duplicateOf: dup.id, reason: dup.reason };
  }
  const verdict = await verifyCandidate(c, ctx.net);
  const businessId = saveBusiness(c, verdict, ctx);
  const outcome = verdict.list === 'primary' ? 'qualified' : verdict.list === 'excluded' ? 'excluded_website' : 'uncertain';
  history(c, outcome, verdict.list === 'excluded' ? `website: ${verdict.websiteUrl ?? 'found'}` : verdict.problems.join('; ') || null, businessId, ctx.runId);
  const score = (getDb().prepare('SELECT score FROM leads WHERE business_id = ?').get(businessId) as { score: number }).score;
  return { outcome, businessId, name: c.name, city: c.city, score, status: verdict.status, problems: verdict.problems };
}

function saveBusiness(c: LeadCandidate, verdict: Verdict, ctx: { runId: string | null; provider: string; actor: string }): string {
  const db = getDb();
  const id = newId('biz');
  const now = nowIso();
  const today = dateInTz();
  const score = verdict.list === 'primary' ? scoreCandidate(c, verdict.status) : { total: 0, parts: {}, weights: {} };
  const verified: Record<string, string[]> = {};
  for (const s of c.sources) for (const f of s.supports.split(/[,;]/).map((x) => x.trim()).filter(Boolean)) (verified[f] ??= []).push(s.url);
  const notes = [...verdict.notes, ...c.websiteChecks.map((w) => `${w.method}: ${w.queryOrUrl} → ${w.finding}`)].join('\n');
  db.transaction(() => {
    db.prepare(
      `INSERT INTO businesses (id, name, normalized_name, industry, category, country, state, city, address, description, services_json, phone, phone_digits, email,
         instagram_url, facebook_url, linkedin_url, contact_page_url, google_maps_url, directory_links_json, social_activity, reputation, website_status, website_url,
         website_notes, opportunity_json, verified_fields_json, inferred_fields_json, missing_json, confidence, research_date, verification_date, run_id, provider, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      c.name.trim(),
      normalizeName(c.name),
      c.industry,
      v(c.category),
      c.country,
      c.state,
      c.city,
      v(c.address) ?? NOT_FOUND,
      v(c.description),
      JSON.stringify(c.services),
      v(c.phone) ?? NOT_FOUND,
      phoneDigits(c.phone) || null,
      v(c.email) ?? NOT_FOUND,
      v(c.instagramUrl),
      v(c.facebookUrl),
      v(c.linkedinUrl),
      v(c.contactPageUrl),
      v(c.googleMapsUrl),
      JSON.stringify(c.directoryLinks),
      v(c.socialActivity),
      v(c.reputation),
      verdict.status,
      verdict.websiteUrl,
      notes.slice(0, 8000),
      JSON.stringify(c.opportunity),
      JSON.stringify(verified),
      JSON.stringify(c.inferred),
      JSON.stringify([...new Set([...c.missing, ...(['phone', 'email', 'address'] as const).filter((k) => isNotFound(c[k]))])]),
      verdict.list === 'primary' ? c.confidence : verdict.list === 'excluded' ? c.confidence : 'low',
      today,
      today,
      ctx.runId,
      ctx.provider,
      now,
      now,
    );
    db.prepare('INSERT INTO leads (id, business_id, list, stage, score, score_breakdown_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      newId('lead'),
      id,
      verdict.list,
      verdict.list === 'primary' ? 'Qualified' : 'Researched',
      score.total,
      JSON.stringify(score),
      now,
      now,
    );
    const src = db.prepare('INSERT INTO lead_sources (id, business_id, url, title, kind, supports, accessed_at, http_status, check_note, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const s of c.sources) {
      const chk = verdict.sourceChecks.find((x) => x.url === s.url);
      src.run(newId('src'), id, s.url, v(s.title), s.kind, s.supports, today, chk?.status ?? null, chk?.note ?? null, chk ? now : null);
    }
    const wc = db.prepare('INSERT INTO website_checks (id, business_id, method, query_or_url, result, evidence, by, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    for (const w of c.websiteChecks) wc.run(newId('wc'), id, w.method, w.queryOrUrl, w.finding, null, 'lead-hunter', now);
    for (const w of verdict.checks) wc.run(newId('wc'), id, w.method, w.queryOrUrl, w.result, w.evidence, 'website-verifier', now);
    db.prepare('INSERT INTO crm_activities (id, business_id, at, actor, kind, content) VALUES (?, ?, ?, ?, ?, ?)').run(
      newId('act'),
      id,
      now,
      ctx.actor,
      'created',
      `Discovered by ${ctx.provider}; verifier verdict: ${verdict.status} → ${verdict.list}${verdict.problems.length ? ` (${verdict.problems.join('; ')})` : ''}`,
    );
  })();
  return id;
}

// ------------------------------------------------------------------------------------------
// Queries used by the API, the orchestrator and reports

export type LeadFilters = {
  list?: string;
  country?: string;
  state?: string;
  city?: string;
  industry?: string;
  websiteStatus?: string;
  minScore?: number;
  researchDate?: string;
  stage?: string;
  q?: string;
  archived?: boolean;
  limit?: number;
  runId?: string;
};

export function listLeads(f: LeadFilters = {}) {
  const where: string[] = [];
  const args: unknown[] = [];
  const add = (sql: string, ...a: unknown[]) => {
    where.push(sql);
    args.push(...a);
  };
  if (f.list) add('l.list = ?', f.list);
  if (f.country) add('b.country = ?', f.country);
  if (f.state) add('lower(b.state) = lower(?)', f.state);
  if (f.city) add('lower(b.city) = lower(?)', f.city);
  if (f.industry) add('lower(b.industry) LIKE lower(?)', `%${f.industry}%`);
  if (f.websiteStatus) add('b.website_status = ?', f.websiteStatus);
  if (f.minScore !== undefined) add('l.score >= ?', f.minScore);
  if (f.researchDate) add('b.research_date = ?', f.researchDate);
  if (f.stage) add('l.stage = ?', f.stage);
  if (f.runId) add('b.run_id = ?', f.runId);
  if (f.q) add('(lower(b.name) LIKE lower(?) OR lower(b.city) LIKE lower(?) OR lower(b.industry) LIKE lower(?) OR b.phone LIKE ?)', `%${f.q}%`, `%${f.q}%`, `%${f.q}%`, `%${f.q}%`);
  add('l.archived = ?', f.archived ? 1 : 0);
  const sql = `SELECT b.*, l.id AS lead_id, l.list, l.stage, l.score, l.score_breakdown_json, l.archived, l.contacted_at
               FROM businesses b JOIN leads l ON l.business_id = b.id
               ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
               ORDER BY l.score DESC, b.created_at DESC LIMIT ?`;
  return getDb().prepare(sql).all(...args, f.limit ?? 500) as LeadRow[];
}

export type LeadRow = {
  id: string;
  name: string;
  industry: string;
  category: string | null;
  country: string;
  state: string | null;
  city: string | null;
  address: string | null;
  description: string | null;
  services_json: string;
  phone: string | null;
  email: string | null;
  instagram_url: string | null;
  facebook_url: string | null;
  linkedin_url: string | null;
  contact_page_url: string | null;
  google_maps_url: string | null;
  directory_links_json: string;
  social_activity: string | null;
  reputation: string | null;
  website_status: string;
  website_url: string | null;
  website_notes: string | null;
  opportunity_json: string | null;
  inferred_fields_json: string;
  missing_json: string;
  confidence: string;
  research_date: string;
  verification_date: string;
  run_id: string | null;
  provider: string;
  created_at: string;
  lead_id: string;
  list: string;
  stage: string;
  score: number;
  score_breakdown_json: string;
  archived: number;
  contacted_at: string | null;
};

export function getLead(businessId: string) {
  const db = getDb();
  const row = db.prepare('SELECT b.*, l.id AS lead_id, l.list, l.stage, l.score, l.score_breakdown_json, l.archived, l.contacted_at FROM businesses b JOIN leads l ON l.business_id = b.id WHERE b.id = ?').get(businessId) as LeadRow | undefined;
  if (!row) return undefined;
  return {
    ...row,
    services: json<string[]>(row.services_json, []),
    directoryLinks: json<string[]>(row.directory_links_json, []),
    opportunity: json<LeadCandidate['opportunity'] | null>(row.opportunity_json, null),
    inferred: json<string[]>(row.inferred_fields_json, []),
    missing: json<string[]>(row.missing_json, []),
    scoreBreakdown: json(row.score_breakdown_json, {}),
    sources: db.prepare('SELECT * FROM lead_sources WHERE business_id = ? ORDER BY kind').all(businessId),
    websiteChecks: db.prepare('SELECT * FROM website_checks WHERE business_id = ? ORDER BY by, at').all(businessId),
    activities: db.prepare('SELECT * FROM crm_activities WHERE business_id = ? ORDER BY at DESC').all(businessId),
    followUps: db.prepare('SELECT * FROM follow_ups WHERE business_id = ? ORDER BY due_date').all(businessId),
    mapsUrl: row.google_maps_url ?? `https://www.google.com/maps/search/${encodeURIComponent(`${row.name} ${row.city ?? ''} ${row.state ?? ''}`)}`,
    sourceHosts: [...new Set((db.prepare('SELECT url FROM lead_sources WHERE business_id = ?').all(businessId) as { url: string }[]).map((s) => hostOf(s.url)))],
  };
}

export function leadStats(date?: string) {
  const db = getDb();
  const d = date ?? dateInTz();
  const one = (sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as { n: number | null }).n ?? 0;
  return {
    date: d,
    qualifiedToday: one("SELECT COUNT(*) n FROM leads l JOIN businesses b ON b.id = l.business_id WHERE l.list = 'primary' AND b.research_date = ?", d),
    researchedToday: one('SELECT COUNT(*) n FROM research_history WHERE substr(at,1,10) = ?', d),
    totals: {
      qualified: one("SELECT COUNT(*) n FROM leads WHERE list = 'primary' AND archived = 0"),
      noWebsite: one("SELECT COUNT(*) n FROM leads l JOIN businesses b ON b.id = l.business_id WHERE l.list = 'primary' AND b.website_status = 'NO_WEBSITE_FOUND'"),
      socialOnly: one("SELECT COUNT(*) n FROM leads l JOIN businesses b ON b.id = l.business_id WHERE l.list = 'primary' AND b.website_status = 'SOCIAL_MEDIA_ONLY'"),
      excludedWebsite: one("SELECT COUNT(*) n FROM leads WHERE list = 'excluded'"),
      uncertain: one("SELECT COUNT(*) n FROM leads WHERE list = 'uncertain'"),
      duplicates: one("SELECT COUNT(*) n FROM research_history WHERE outcome = 'duplicate'"),
      researched: one('SELECT COUNT(*) n FROM research_history'),
      avgScore: Math.round(one("SELECT AVG(score) n FROM leads WHERE list = 'primary' AND archived = 0")),
    },
    byStage: db.prepare('SELECT stage, COUNT(*) n FROM leads WHERE archived = 0 GROUP BY stage').all(),
    byIndustry: db.prepare("SELECT b.industry, COUNT(*) n FROM leads l JOIN businesses b ON b.id = l.business_id WHERE l.list = 'primary' GROUP BY b.industry ORDER BY n DESC").all(),
    byState: db.prepare("SELECT b.country, b.state, COUNT(*) n FROM leads l JOIN businesses b ON b.id = l.business_id WHERE l.list = 'primary' GROUP BY b.country, b.state ORDER BY n DESC").all(),
  };
}

export function updateLead(businessId: string, patch: { stage?: string; archived?: boolean; contacted?: boolean; note?: string }, actor: string) {
  const db = getDb();
  const now = nowIso();
  const lead = db.prepare('SELECT * FROM leads WHERE business_id = ?').get(businessId) as { stage: string } | undefined;
  if (!lead) throw new Error('Lead not found');
  const act = db.prepare('INSERT INTO crm_activities (id, business_id, at, actor, kind, content) VALUES (?, ?, ?, ?, ?, ?)');
  db.transaction(() => {
    if (patch.stage && patch.stage !== lead.stage) {
      db.prepare('UPDATE leads SET stage = ?, updated_at = ? WHERE business_id = ?').run(patch.stage, now, businessId);
      act.run(newId('act'), businessId, now, actor, 'stage', `${lead.stage} → ${patch.stage}`);
    }
    if (patch.archived !== undefined) {
      db.prepare('UPDATE leads SET archived = ?, updated_at = ? WHERE business_id = ?').run(patch.archived ? 1 : 0, now, businessId);
      act.run(newId('act'), businessId, now, actor, patch.archived ? 'archived' : 'restored', patch.archived ? 'Archived' : 'Restored');
    }
    if (patch.contacted) {
      db.prepare("UPDATE leads SET contacted_at = ?, stage = 'Contacted', updated_at = ? WHERE business_id = ?").run(now, now, businessId);
      act.run(newId('act'), businessId, now, actor, 'contacted', 'Marked as contacted (outreach done outside NEXUS)');
    }
    if (patch.note?.trim()) act.run(newId('act'), businessId, now, actor, 'note', patch.note.trim().slice(0, 4000));
  })();
}

export function updateBusinessFields(businessId: string, fields: Partial<Record<'phone' | 'email' | 'address' | 'instagram_url' | 'facebook_url' | 'linkedin_url' | 'description', string>>, actor: string) {
  const db = getDb();
  const allowed = ['phone', 'email', 'address', 'instagram_url', 'facebook_url', 'linkedin_url', 'description'] as const;
  const sets: string[] = [];
  const args: unknown[] = [];
  for (const k of allowed) {
    if (fields[k] === undefined) continue;
    sets.push(`${k} = ?`);
    args.push(fields[k]!.trim() || NOT_FOUND);
    if (k === 'phone') {
      sets.push('phone_digits = ?');
      args.push(phoneDigits(fields[k]) || null);
    }
  }
  if (!sets.length) return;
  const now = nowIso();
  db.prepare(`UPDATE businesses SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).run(...args, now, businessId);
  db.prepare('INSERT INTO crm_activities (id, business_id, at, actor, kind, content) VALUES (?, ?, ?, ?, ?, ?)').run(newId('act'), businessId, now, actor, 'edited', `Edited: ${Object.keys(fields).join(', ')} (manual edit — not from research)`);
}

export function addFollowUp(businessId: string, dueDate: string, note: string, actor: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) throw new Error('Due date must be YYYY-MM-DD');
  const db = getDb();
  const now = nowIso();
  db.prepare('INSERT INTO follow_ups (id, business_id, due_date, note, status, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(newId('fu'), businessId, dueDate, note.trim().slice(0, 1000), 'open', now);
  db.prepare("UPDATE leads SET stage = CASE WHEN stage IN ('Contacted','Replied') THEN 'Follow-up required' ELSE stage END, updated_at = ? WHERE business_id = ?").run(now, businessId);
  db.prepare('INSERT INTO crm_activities (id, business_id, at, actor, kind, content) VALUES (?, ?, ?, ?, ?, ?)').run(newId('act'), businessId, now, actor, 'follow_up', `Follow-up on ${dueDate}: ${note.trim().slice(0, 200)}`);
}
