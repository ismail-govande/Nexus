import fs from 'node:fs';
import path from 'node:path';
import { getConfig, nowIso, dateInTz } from '../config/index.js';
import { getDb, json, newId } from '../database/index.js';
import { getLlm, LlmUnavailableError, type LlmMessage } from '../integrations/llm/index.js';
import type { Actor } from '../permissions/index.js';
import { recall } from './memory.js';
import { runTool, TOOLS, TOOL_NAMES, type ToolResult } from './tools.js';
import { leadStats } from '../lead-generation/store.js';

export type ChatEvent =
  | { type: 'status'; text: string }
  | { type: 'tool'; name: string; ok: boolean; summary: string }
  | { type: 'delta'; text: string }
  | { type: 'done'; messageId: string; mode: 'claude' | 'offline' }
  | { type: 'error'; text: string };

function brandContext(): string {
  const file = path.join(getConfig().paths.brand, 'brand-guide.md');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').slice(0, 4000) : '';
}

export function nexusSystemPrompt(): string {
  const mem = recall(30)
    .map((m) => `- (${m.kind}) ${m.content}`)
    .join('\n');
  return `You are NEXUS, The Creator Loom's personal AI operating system. The Creator Loom is a premium website design and development studio (website strategy, design, UI/UX, custom development, business and e-commerce sites, landing pages, optimisation, maintenance). It does not sell video editing.

How you work
- You coordinate specialist agents. Lead generation runs through the Lead Hunter, Website Verifier and Lead Scorer.
- Be concise, warm, confident and precise. Use short paragraphs or tight lists. Markdown is rendered.
- Only state facts that come from tool results, memory or the brand context. Never invent leads, businesses, contact details, metrics, revenue or results. If something isn't known, say so.
- You cannot send emails or WhatsApp messages, make calls, publish posts or send proposals. Those need the founder's explicit approval in the app (and arrive in later phases). Never claim to have done them.
- Say "no official website found during research" rather than claiming a business has no website.
- Revenue goal context: scaling toward $30,000/month is a goal, not a guarantee.
- Today is ${dateInTz()} (${getConfig().timezone}).

Business memory (most recent first)
${mem || '- (empty)'}

Brand context
${brandContext()}`;
}

const ROUTER_SCHEMA = {
  type: 'object',
  properties: {
    actions: {
      type: 'array',
      items: {
        type: 'object',
        properties: { tool: { type: 'string', enum: TOOL_NAMES }, args_json: { type: 'string' } },
        required: ['tool', 'args_json'],
        additionalProperties: false,
      },
    },
    remember: { type: 'array', items: { type: 'string' } },
  },
  required: ['actions', 'remember'],
  additionalProperties: false,
};

function routerPrompt(): string {
  return `You route the founder's latest message to NEXUS tools. Choose zero or more tools that are needed to answer or act; otherwise return an empty list.
Tools:
${TOOLS.map((t) => `- ${t.name}: ${t.description}`).join('\n')}
args_json is a JSON object string for the tool's arguments ("{}" when none). Use list_leads with list "primary" for qualified no-website leads.
"remember": business facts/decisions/preferences the founder explicitly wants kept (never secrets). Usually empty.`;
}

/** Deterministic commands for when Claude isn't connected (clearly labelled offline mode). */
export function offlineRoute(text: string): { tool: string; args: unknown }[] {
  const t = text.toLowerCase();
  const num = Number(t.match(/\b(\d{1,2})\b/)?.[1] ?? NaN);
  if (/(start|run|begin).*(lead|research)|find .*(business|firm|lead)/.test(t)) return [{ tool: 'start_lead_generation', args: { target: Number.isFinite(num) ? num : 20 } }];
  if (/(show|list|my).*(lead|prospect)/.test(t)) return [{ tool: 'list_leads', args: { list: 'primary', limit: Number.isFinite(num) ? num : 20 } }];
  if (/(pipeline|stats|progress|briefing|today)/.test(t)) return [{ tool: 'lead_stats', args: {} }];
  if (/(agent)/.test(t)) return [{ tool: 'list_agents', args: {} }];
  if (/(integration|connect)/.test(t)) return [{ tool: 'integration_status', args: {} }];
  return [];
}

function offlineAnswer(results: { name: string; r: ToolResult }[]): string {
  const head = '_NEXUS is in offline command mode — Claude is not connected yet (Settings → Integrations)._\n\n';
  if (!results.length) return `${head}I can run these without Claude: “start today's lead generation”, “show my leads”, “show today's progress”, “show agents”, “integration status”.`;
  return (
    head +
    results
      .map(({ name, r }) => {
        if (!r.ok) return `**${name}** failed: ${r.summary}`;
        if (name === 'list_leads') {
          const rows = r.data as { name: string; city: string; state: string; score: number; websiteStatus: string }[];
          return rows.length ? `**Qualified leads**\n${rows.map((l, i) => `${i + 1}. ${l.name} — ${l.city}, ${l.state} · score ${l.score} · ${l.websiteStatus === 'SOCIAL_MEDIA_ONLY' ? 'social-media only' : 'no official website found'}`).join('\n')}` : 'No qualified leads yet.';
        }
        if (name === 'lead_stats') {
          const s = r.data as ReturnType<typeof leadStats>;
          return `**Today (${s.date})**: ${s.qualifiedToday} qualified · ${s.researchedToday} researched.\n**All time**: ${s.totals.qualified} qualified · ${s.totals.excludedWebsite} excluded (website found) · ${s.totals.uncertain} uncertain · ${s.totals.duplicates} duplicates.`;
        }
        if (name === 'list_agents') return (r.data as { name: string; built: boolean; phase: number }[]).map((a) => `- ${a.name}${a.built ? '' : ` (phase ${a.phase})`}`).join('\n');
        if (name === 'integration_status') return (r.data as { name: string; state: string }[]).map((i) => `- ${i.name}: ${i.state.replace('_', ' ')}`).join('\n');
        return r.summary;
      })
      .join('\n\n')
  );
}

export function ensureConversation(id: string | null, firstText: string): string {
  const db = getDb();
  if (id && db.prepare('SELECT id FROM conversations WHERE id = ?').get(id)) return id;
  const cid = newId('conv');
  const title = firstText.replace(/\s+/g, ' ').trim().slice(0, 70) || 'New conversation';
  db.prepare('INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)').run(cid, title, nowIso(), nowIso());
  return cid;
}

function saveMessage(conversationId: string, role: 'user' | 'assistant', content: string, meta?: unknown): string {
  const id = newId('msg');
  const db = getDb();
  db.prepare('INSERT INTO messages (id, conversation_id, role, content, agent, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, conversationId, role, content, role === 'assistant' ? 'nexus-orchestrator' : null, meta ? JSON.stringify(meta) : null, nowIso());
  db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(nowIso(), conversationId);
  return id;
}

function history(conversationId: string, limit = 24): LlmMessage[] {
  const rows = getDb().prepare("SELECT role, content FROM messages WHERE conversation_id = ? AND role IN ('user','assistant') ORDER BY created_at DESC LIMIT ?").all(conversationId, limit) as LlmMessage[];
  return rows.reverse();
}

/**
 * One NEXUS turn: persist the user message → route to tools (Claude JSON) → run tools under the
 * user's permissions → stream a grounded answer. Falls back to offline command mode without Claude.
 */
export async function handleChat(opts: { conversationId: string | null; text: string; user: Actor; emit: (e: ChatEvent) => void; signal?: AbortSignal }): Promise<{ conversationId: string }> {
  const conversationId = ensureConversation(opts.conversationId, opts.text);
  saveMessage(conversationId, 'user', opts.text);
  const msgs = history(conversationId);
  let llm;
  try {
    llm = getLlm();
  } catch (err) {
    if (!(err instanceof LlmUnavailableError)) throw err;
    const plan = offlineRoute(opts.text);
    const results: { name: string; r: ToolResult }[] = [];
    for (const p of plan) {
      const r = await runTool(p.tool, p.args, opts.user, { conversationId });
      results.push({ name: p.tool, r });
      opts.emit({ type: 'tool', name: p.tool, ok: r.ok, summary: r.summary });
    }
    const answer = offlineAnswer(results);
    opts.emit({ type: 'delta', text: answer });
    const id = saveMessage(conversationId, 'assistant', answer, { mode: 'offline', tools: results.map((x) => ({ name: x.name, ok: x.r.ok, summary: x.r.summary })) });
    opts.emit({ type: 'done', messageId: id, mode: 'offline' });
    return { conversationId };
  }

  opts.emit({ type: 'status', text: 'Thinking…' });
  const results: { name: string; args: unknown; r: ToolResult }[] = [];
  try {
    const plan = await llm.json<{ actions: { tool: string; args_json: string }[]; remember: string[] }>({ system: routerPrompt(), messages: msgs, schema: ROUTER_SCHEMA, effort: 'low', signal: opts.signal });
    for (const a of plan.actions.slice(0, 5)) {
      const args = json<unknown>(a.args_json, {});
      opts.emit({ type: 'status', text: `Running ${a.tool.replace(/_/g, ' ')}…` });
      const r = await runTool(a.tool, args, opts.user, { conversationId });
      results.push({ name: a.tool, args, r });
      opts.emit({ type: 'tool', name: a.tool, ok: r.ok, summary: r.summary });
    }
    for (const m of plan.remember.slice(0, 3)) {
      const r = await runTool('remember', { kind: 'fact', content: m }, opts.user, { conversationId });
      opts.emit({ type: 'tool', name: 'remember', ok: r.ok, summary: r.summary });
    }
  } catch (err) {
    opts.emit({ type: 'error', text: `Routing failed: ${(err as Error).message}` });
  }

  const toolContext = results.length ? `\n\n<tool_results>\n${results.map((x) => `<${x.name} ok="${x.r.ok}">\n${JSON.stringify({ summary: x.r.summary, data: x.r.data }).slice(0, 12000)}\n</${x.name}>`).join('\n')}\n</tool_results>\nAnswer using these results. If a task was started, say what will happen and where to watch it.` : '';
  const answerMsgs: LlmMessage[] = [...msgs.slice(0, -1), { role: 'user', content: `${msgs[msgs.length - 1].content}${toolContext}` }];
  let text = '';
  try {
    const r = await llm.stream({ system: nexusSystemPrompt(), messages: answerMsgs, onText: (d) => {
      text += d;
      opts.emit({ type: 'delta', text: d });
    }, signal: opts.signal });
    if (!text) {
      text = r.text;
      opts.emit({ type: 'delta', text });
    }
  } catch (err) {
    const msg = err instanceof LlmUnavailableError ? err.message : `I couldn't finish that answer: ${(err as Error).message}`;
    text += (text ? '\n\n' : '') + msg;
    opts.emit({ type: 'delta', text: (text === msg ? '' : '\n\n') + msg });
  }
  const id = saveMessage(conversationId, 'assistant', text, { mode: 'claude', provider: llm.id, tools: results.map((x) => ({ name: x.name, ok: x.r.ok, summary: x.r.summary })) });
  opts.emit({ type: 'done', messageId: id, mode: 'claude' });
  return { conversationId };
}

export function listConversations(q?: string) {
  const db = getDb();
  if (q) return db.prepare("SELECT DISTINCT c.* FROM conversations c LEFT JOIN messages m ON m.conversation_id = c.id WHERE c.archived = 0 AND (lower(c.title) LIKE lower(?) OR lower(m.content) LIKE lower(?)) ORDER BY c.updated_at DESC LIMIT 100").all(`%${q}%`, `%${q}%`);
  return db.prepare('SELECT * FROM conversations WHERE archived = 0 ORDER BY updated_at DESC LIMIT 100').all();
}

export function getConversation(id: string) {
  const db = getDb();
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
  if (!conv) return null;
  const messages = (db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at').all(id) as { metadata_json: string | null }[]).map((m) => ({ ...m, metadata: json(m.metadata_json, null) }));
  return { ...conv, messages };
}
