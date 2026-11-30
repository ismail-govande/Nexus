import { getDb, json } from '../database/index.js';
import { nowIso } from '../config/index.js';
import type { Actor } from './index.js';

const SECRET_KEY = /(password|token|secret|api[_-]?key|authorization|cookie)/i;

/** Strips anything that looks like a credential before it is written to the audit log. */
function redact(v: unknown): unknown {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(redact);
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, val]) => [k, SECRET_KEY.test(k) ? '[redacted]' : redact(val)]));
}

export function audit(actor: Actor | string, action: string, target: string | null, details?: unknown, outcome: 'ok' | 'denied' | 'error' = 'ok'): void {
  const label = typeof actor === 'string' ? actor : actor.kind === 'user' ? `user:${actor.id}` : `${actor.kind}:${actor.id}`;
  const userId = typeof actor !== 'string' && actor.kind === 'user' ? actor.id : null;
  getDb()
    .prepare('INSERT INTO audit_log (at, user_id, actor, action, target, outcome, details_json) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(nowIso(), userId, label, action, target, outcome, details === undefined ? null : JSON.stringify(redact(details)));
}

export function recentAudit(limit = 100) {
  return (getDb().prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit) as { details_json: string | null }[]).map((r) => ({ ...r, details: json(r.details_json, null) }));
}
