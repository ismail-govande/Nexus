import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, getConfig, nowIso } from '../config/index.js';
import { MIGRATIONS } from './migrations.js';

export type DB = Database.Database;
let cached: { file: string; db: DB } | null = null;

/** One connection per process; migrations run on open. */
export function getDb(): DB {
  const file = getConfig().paths.db;
  if (cached && cached.file === file && cached.db.open) return cached.db;
  ensureDir(path.dirname(file));
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  try {
    fs.chmodSync(file, 0o600); // database readable only by this macOS user
  } catch {
    /* best effort */
  }
  cached = { file, db };
  return db;
}

export function closeDb(): void {
  if (cached?.db.open) cached.db.close();
  cached = null;
}

export function migrate(db: DB): number[] {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
  const done = new Set((db.prepare('SELECT version FROM schema_migrations').all() as { version: number }[]).map((r) => r.version));
  const applied: number[] = [];
  for (const m of MIGRATIONS) {
    if (done.has(m.version)) continue;
    db.transaction(() => {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(m.version, m.name, nowIso());
    })();
    applied.push(m.version);
  }
  return applied;
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, 'x')}`;
}

export function json<T>(v: string | null | undefined, fallback: T): T {
  if (!v) return fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}

/** Online backup to data/backups/nexus-<timestamp>.db (consistent while the app runs). */
export async function backupDatabase(): Promise<string> {
  const cfg = getConfig();
  const dir = ensureDir(cfg.paths.backups);
  const file = path.join(dir, `nexus-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  await getDb().backup(file);
  fs.chmodSync(file, 0o600);
  return file;
}

/** Restore replaces the live database file; callers must restart the backend afterwards. */
export function restoreDatabase(backupFile: string): void {
  const cfg = getConfig();
  if (!fs.existsSync(backupFile)) throw new Error('Backup not found');
  const check = new Database(backupFile, { readonly: true });
  const ok = check.pragma('integrity_check', { simple: true });
  check.close();
  if (ok !== 'ok') throw new Error(`Backup failed integrity check: ${ok}`);
  closeDb();
  fs.copyFileSync(backupFile, cfg.paths.db);
  for (const ext of ['-wal', '-shm']) fs.rmSync(cfg.paths.db + ext, { force: true });
}
