import { getDb, newId } from '../database/index.js';
import { nowIso } from '../config/index.js';

export type MemoryRow = { id: string; kind: 'fact' | 'decision' | 'preference' | 'context'; content: string; source: string; pinned: number; created_at: string };

const SECRETISH = /(password|passcode|api[_ -]?key|secret|token|\bsk-[a-z0-9]|otp|one[- ]time code|cvv|card number)/i;

/** Stores a business fact/decision. Refuses anything that looks like a credential. */
export function remember(kind: MemoryRow['kind'], content: string, source: string): MemoryRow {
  const text = content.trim().slice(0, 1000);
  if (!text) throw new Error('Empty memory');
  if (SECRETISH.test(text)) throw new Error('NEXUS does not store passwords, keys, tokens or codes in memory');
  const dup = getDb().prepare('SELECT * FROM memory WHERE lower(content) = lower(?)').get(text) as MemoryRow | undefined;
  if (dup) return dup;
  const id = newId('mem');
  getDb().prepare('INSERT INTO memory (id, kind, content, source, pinned, created_at) VALUES (?, ?, ?, ?, 0, ?)').run(id, kind, text, source, nowIso());
  return getDb().prepare('SELECT * FROM memory WHERE id = ?').get(id) as MemoryRow;
}

export function recall(limit = 40): MemoryRow[] {
  return getDb().prepare('SELECT * FROM memory ORDER BY pinned DESC, created_at DESC LIMIT ?').all(limit) as MemoryRow[];
}

export function forget(id: string): boolean {
  return getDb().prepare('DELETE FROM memory WHERE id = ?').run(id).changes > 0;
}
