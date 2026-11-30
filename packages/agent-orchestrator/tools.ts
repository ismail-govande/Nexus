import { z } from 'zod';
import { assertCan, audit, type Action, type Actor } from '../permissions/index.js';
import { getDb } from '../database/index.js';
import { getLead, leadStats, listLeads } from '../lead-generation/store.js';
import { listRuns } from '../lead-generation/run.js';
import { AGENTS } from './agents.js';
import { listTasks, startTask } from './tasks.js';
import { remember } from './memory.js';
import { listIntegrations } from '../integrations/registry.js';

export type ToolResult = { ok: boolean; summary: string; data?: unknown };
type ToolDef<T extends z.ZodTypeAny> = { name: string; description: string; action: Action; args: T; run: (args: z.infer<T>, actor: Actor, ctx: { conversationId: string | null }) => Promise<ToolResult> | ToolResult };

const def = <T extends z.ZodTypeAny>(d: ToolDef<T>) => d;

const compactLead = (r: ReturnType<typeof listLeads>[number]) => ({
  id: r.id,
  name: r.name,
  industry: r.industry,
  city: r.city,
  state: r.state,
  country: r.country,
  websiteStatus: r.website_status,
  phone: r.phone,
  instagram: r.instagram_url,
  score: r.score,
  stage: r.stage,
  researchDate: r.research_date,
});

/** Every capability NEXUS can use from chat. Each maps to a permission action; external actions are absent. */
export const TOOLS = [
  def({
    name: 'start_lead_generation',
    description: 'Start the Lead Hunter: find and verify real businesses with no identified official website. Optional filters: target count, country, states, cities, industries.',
    action: 'leads.run',
    args: z.object({
      target: z.number().int().min(1).max(50).default(20),
      country: z.string().default('United States'),
      states: z.array(z.string()).default([]),
      cities: z.array(z.string()).default([]),
      industries: z.array(z.string()).default([]),
    }),
    run: (a, actor, ctx) => {
      const task = startTask({ agentId: 'lead-hunter', kind: 'leads.daily', title: `Lead generation: ${a.target} ${a.industries.join(', ') || 'mixed industries'} in ${a.cities.join(', ') || a.states.join(', ') || a.country}`, input: { ...a, kind: 'manual' }, createdBy: actorLabel(actor), conversationId: ctx.conversationId });
      return { ok: true, summary: `Lead Hunter started (task ${task.id}). Progress is live in Daily Lead Generation.`, data: { taskId: task.id } };
    },
  }),
  def({
    name: 'list_leads',
    description: 'List leads from the CRM. Filters: list (primary=qualified no-website, uncertain, excluded), state, city, industry, minScore, researchDate (YYYY-MM-DD), stage, limit.',
    action: 'leads.read',
    args: z.object({
      list: z.enum(['primary', 'uncertain', 'excluded', 'redesign']).default('primary'),
      state: z.string().optional(),
      city: z.string().optional(),
      industry: z.string().optional(),
      minScore: z.number().optional(),
      researchDate: z.string().optional(),
      stage: z.string().optional(),
      limit: z.number().int().min(1).max(50).default(20),
    }),
    run: (a) => {
      const rows = listLeads(a);
      return { ok: true, summary: `${rows.length} lead(s)`, data: rows.map(compactLead) };
    },
  }),
  def({
    name: 'get_lead',
    description: 'Full research record for one business (sources, website checks, opportunity). Pass the business id or an exact name.',
    action: 'leads.read',
    args: z.object({ idOrName: z.string() }),
    run: (a) => {
      let lead = getLead(a.idOrName);
      if (!lead) {
        const row = getDb().prepare('SELECT id FROM businesses WHERE lower(name) = lower(?)').get(a.idOrName) as { id: string } | undefined;
        if (row) lead = getLead(row.id);
      }
      return lead ? { ok: true, summary: lead.name, data: { ...lead, website_notes: lead.website_notes?.slice(0, 1500) } } : { ok: false, summary: 'No such lead' };
    },
  }),
  def({ name: 'lead_stats', description: 'Today’s lead-generation progress and CRM totals.', action: 'leads.read', args: z.object({ date: z.string().optional() }), run: (a) => ({ ok: true, summary: 'stats', data: leadStats(a.date) }) }),
  def({ name: 'recent_runs', description: 'Recent lead-generation runs with counts and report paths.', action: 'leads.read', args: z.object({ limit: z.number().int().min(1).max(20).default(5) }), run: (a) => ({ ok: true, summary: 'runs', data: listRuns(a.limit) }) }),
  def({ name: 'list_tasks', description: 'Recent agent tasks and their status/progress.', action: 'agents.read', args: z.object({ limit: z.number().int().min(1).max(20).default(8) }), run: (a) => ({ ok: true, summary: 'tasks', data: listTasks(a.limit).map((t) => ({ id: t.id, agent: t.agent_id, title: t.title, status: t.status, progress: t.progress, label: t.progress_label, error: t.error })) }) }),
  def({ name: 'list_agents', description: 'The NEXUS agent roster and which phase each is built in.', action: 'agents.read', args: z.object({}), run: () => ({ ok: true, summary: 'agents', data: AGENTS.map((a) => ({ id: a.id, name: a.name, built: a.built, phase: a.phase, role: a.role })) }) }),
  def({ name: 'integration_status', description: 'Which integrations are connected, disconnected or awaiting credentials.', action: 'agents.read', args: z.object({}), run: () => ({ ok: true, summary: 'integrations', data: listIntegrations().map((i) => ({ name: i.name, state: i.state, detail: i.detail })) }) }),
  def({
    name: 'remember',
    description: 'Save a business fact, decision or preference to long-term memory (never passwords, keys or codes).',
    action: 'memory.write',
    args: z.object({ kind: z.enum(['fact', 'decision', 'preference', 'context']).default('fact'), content: z.string().min(3).max(1000) }),
    run: (a, actor) => {
      const m = remember(a.kind, a.content, actorLabel(actor));
      return { ok: true, summary: `Remembered: ${m.content}` };
    },
  }),
];

export const TOOL_NAMES = TOOLS.map((t) => t.name);

export function actorLabel(actor: Actor): string {
  return actor.kind === 'user' ? `user:${actor.id}` : `${actor.kind}:${actor.id}`;
}

/** Runs a tool as the orchestrator agent on behalf of the signed-in user, enforcing permissions. */
export async function runTool(name: string, rawArgs: unknown, user: Actor, ctx: { conversationId: string | null }): Promise<ToolResult> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { ok: false, summary: `Unknown tool ${name}` };
  const agent: Actor = { kind: 'agent', id: 'nexus-orchestrator', onBehalfOf: user.kind === 'user' ? { id: user.id, role: user.role } : null };
  try {
    assertCan(agent, tool.action);
  } catch (err) {
    audit(agent, `tool.${name}`, null, { error: (err as Error).message }, 'denied');
    return { ok: false, summary: (err as Error).message };
  }
  const parsed = (tool.args as z.ZodTypeAny).safeParse(rawArgs ?? {});
  if (!parsed.success) return { ok: false, summary: `Invalid arguments for ${name}: ${parsed.error.issues.map((i) => i.message).join('; ')}` };
  try {
    const r = await (tool.run as (a: unknown, actor: Actor, c: { conversationId: string | null }) => Promise<ToolResult> | ToolResult)(parsed.data, user, ctx);
    audit(agent, `tool.${name}`, null, { args: parsed.data, ok: r.ok });
    return r;
  } catch (err) {
    audit(agent, `tool.${name}`, null, { error: (err as Error).message }, 'error');
    return { ok: false, summary: (err as Error).message };
  }
}
