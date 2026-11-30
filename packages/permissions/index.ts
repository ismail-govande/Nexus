import crypto from 'node:crypto';
import { getDb, newId } from '../database/index.js';
import { nowIso } from '../config/index.js';
import type { Role } from '../shared-types/index.js';
import { audit } from './audit.js';

export { audit } from './audit.js';

/**
 * Action catalogue. Every agent tool and API route maps to one action.
 *   read      — look at local data
 *   write     — change local data (CRM notes, lead stage)
 *   research  — read public sources on the internet (no contact with the business)
 *   external  — anything that reaches another person/business or the public (email, WhatsApp, call, proposal, post)
 *   admin     — configuration, backups, deletion
 * External actions ALWAYS need an approval bound to the exact payload, decided by a human.
 */
export type Risk = 'read' | 'write' | 'research' | 'external' | 'admin';

export const ACTIONS = {
  'chat.use': 'read',
  'leads.read': 'read',
  'leads.update': 'write',
  'leads.export': 'write',
  'leads.run': 'research',
  'leads.import': 'write',
  'agents.read': 'read',
  'tasks.cancel': 'write',
  'memory.write': 'write',
  'automations.manage': 'admin',
  'automations.run': 'research',
  'integrations.test': 'admin',
  'settings.manage': 'admin',
  'data.backup': 'admin',
  'data.delete': 'admin',
  'approvals.decide': 'admin',
  // Phase 2: team and the social content workflow
  'team.manage': 'admin',
  'social.manage': 'admin', // create, approve, reject, assign, upload: owner only
  'social.workspace': 'read', // the employee's own assigned content (the database narrows it further)
  'profile.self': 'read',
  // External actions (Phase 4+ adapters call assertApproved before doing anything)
  'email.send': 'external',
  'whatsapp.send': 'external',
  'call.start': 'external',
  'proposal.send': 'external',
  'social.publish': 'external',
} as const satisfies Record<string, Risk>;
export type Action = keyof typeof ACTIONS;

const ROLE_ALLOWS: Record<Role, Risk[]> = {
  owner: ['read', 'write', 'research', 'external', 'admin'],
  operator: ['read', 'write', 'research'],
  viewer: ['read'],
  social_media_manager: [], // never granted by risk level: see ROLE_ONLY
};

/**
 * Roles that may ONLY perform the listed actions, whatever their risk. The Social Media Manager can read her own
 * workspace and profile and nothing else: no leads, CRM, agents, chat, approvals, settings or reports.
 */
const ROLE_ONLY: Partial<Record<Role, readonly Action[]>> = {
  social_media_manager: ['social.workspace', 'profile.self'],
};

export function riskOf(action: Action): Risk {
  return ACTIONS[action];
}

export function roleCan(role: Role, action: Action): boolean {
  const only = ROLE_ONLY[role];
  if (only) return only.includes(action);
  return (ROLE_ALLOWS[role] ?? []).includes(ACTIONS[action]);
}

export class PermissionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermissionError';
  }
}

/** Actor = who is acting: a signed-in human ('user:<id>'), an agent ('agent:<id>') or the scheduler. */
export type Actor = { kind: 'user'; id: string; role: Role } | { kind: 'agent'; id: string; onBehalfOf: { id: string; role: Role } | null } | { kind: 'scheduler'; id: string };

const AGENT_MAX: Risk[] = ['read', 'write', 'research'];
const SCHEDULER_MAX: Risk[] = ['read', 'write', 'research'];

/**
 * Throws unless the actor may perform the action. Agents and the scheduler can never perform
 * external or admin actions themselves; an agent's rights are also capped by the user it serves.
 */
export function assertCan(actor: Actor, action: Action): void {
  const risk = ACTIONS[action];
  if (actor.kind === 'user') {
    if (!roleCan(actor.role, action)) throw new PermissionError(`Role ${actor.role} may not perform ${action}`);
    return;
  }
  if (actor.kind === 'scheduler') {
    if (!SCHEDULER_MAX.includes(risk)) throw new PermissionError(`The scheduler may not perform ${action}`);
    return;
  }
  if (!AGENT_MAX.includes(risk)) throw new PermissionError(`Agent ${actor.id} may not perform ${action} (${risk} actions need a human)`);
  if (actor.onBehalfOf && !roleCan(actor.onBehalfOf.role, action)) throw new PermissionError(`Agent ${actor.id} acts for a ${actor.onBehalfOf.role}, who may not perform ${action}`);
}

export function actorLabel(actor: Actor): string {
  return actor.kind === 'user' ? `user:${actor.id}` : actor.kind === 'agent' ? `agent:${actor.id}` : `scheduler:${actor.id}`;
}

// ---------------------------------------------------------------------------------------------
// Approvals — bound to the exact payload (SHA-256 of canonical JSON).

export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(',')}}`;
}
export const payloadHash = (payload: unknown) => crypto.createHash('sha256').update(canonicalJson(payload)).digest('hex');

export type ApprovalRow = {
  id: string;
  action: Action;
  target: string | null;
  summary: string;
  payload_json: string;
  payload_hash: string;
  requested_by: string;
  status: 'pending' | 'approved' | 'rejected' | 'consumed' | 'expired';
  decided_by: string | null;
  decided_at: string | null;
  created_at: string;
};

/** Agents call this to ask the owner for permission. It never performs the action. */
export function requestApproval(requestedBy: Actor, action: Action, target: string | null, summary: string, payload: unknown): ApprovalRow {
  if (ACTIONS[action] !== 'external') throw new PermissionError(`${action} does not use approvals`);
  const id = newId('apr');
  getDb()
    .prepare('INSERT INTO approvals (id, action, target, summary, payload_json, payload_hash, requested_by, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, action, target, summary, JSON.stringify(payload), payloadHash(payload), actorLabel(requestedBy), 'pending', nowIso());
  audit(requestedBy, 'approval.requested', `${action}:${target ?? ''}`, { approvalId: id, summary });
  return getDb().prepare('SELECT * FROM approvals WHERE id = ?').get(id) as ApprovalRow;
}

/** Only a signed-in owner can decide. Agents, the orchestrator and the scheduler cannot. */
export function decideApproval(decider: Actor, approvalId: string, decision: 'approved' | 'rejected'): ApprovalRow {
  if (decider.kind !== 'user') throw new PermissionError('Only a signed-in human can decide approvals');
  assertCan(decider, 'approvals.decide');
  const row = getDb().prepare('SELECT * FROM approvals WHERE id = ?').get(approvalId) as ApprovalRow | undefined;
  if (!row) throw new PermissionError('Approval not found');
  if (row.status !== 'pending') throw new PermissionError(`Approval is already ${row.status}`);
  getDb().prepare('UPDATE approvals SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?').run(decision, actorLabel(decider), nowIso(), approvalId);
  audit(decider, `approval.${decision}`, `${row.action}:${row.target ?? ''}`, { approvalId });
  return getDb().prepare('SELECT * FROM approvals WHERE id = ?').get(approvalId) as ApprovalRow;
}

/**
 * Called by every external adapter immediately before acting. The payload it is about to send must hash
 * to exactly what the human approved; the approval is then consumed so it cannot be replayed.
 */
export function consumeApproval(approvalId: string, action: Action, payload: unknown): ApprovalRow {
  const db = getDb();
  const row = db.prepare('SELECT * FROM approvals WHERE id = ?').get(approvalId) as ApprovalRow | undefined;
  if (!row) throw new PermissionError('No approval');
  if (row.action !== action) throw new PermissionError(`Approval is for ${row.action}, not ${action}`);
  if (row.status !== 'approved') throw new PermissionError(`Approval is ${row.status}`);
  if (row.payload_hash !== payloadHash(payload)) throw new PermissionError('Content changed after approval — it must be approved again');
  const res = db.prepare("UPDATE approvals SET status = 'consumed' WHERE id = ? AND status = 'approved'").run(approvalId);
  if (res.changes !== 1) throw new PermissionError('Approval was already used');
  return { ...row, status: 'consumed' };
}

export function listApprovals(status?: ApprovalRow['status']): ApprovalRow[] {
  const db = getDb();
  return (status ? db.prepare('SELECT * FROM approvals WHERE status = ? ORDER BY created_at DESC').all(status) : db.prepare('SELECT * FROM approvals ORDER BY created_at DESC LIMIT 200').all()) as ApprovalRow[];
}
