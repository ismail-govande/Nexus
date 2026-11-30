import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const ROOT = path.resolve(import.meta.dirname, '../..');
export const MIGRATIONS_DIR = path.join(ROOT, 'supabase/migrations');

export const migrationFiles = () => fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();

/** A throwaway in-process Postgres with the Supabase stub and every migration applied, in order. */
export async function freshDatabase(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(fs.readFileSync(path.join(ROOT, 'tests/db/supabase-stub.sql'), 'utf8'));
  for (const f of migrationFiles()) {
    try {
      await db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8'));
    } catch (err) {
      throw new Error(`Migration ${f} failed: ${(err as Error).message}`);
    }
  }
  return db;
}

export type Result = { ok: true; rows: Record<string, unknown>[] } | { ok: false; error: string };

/** Run SQL as a given database role with a given Supabase user id (null = no user, like the backend's service role). */
export async function as(db: PGlite, who: { role: 'anon' | 'authenticated' | 'service_role'; uid?: string | null }, sql: string, params: unknown[] = []): Promise<Result> {
  const claims = JSON.stringify({ role: who.role, ...(who.uid ? { sub: who.uid } : {}) });
  await db.exec(`reset role; select set_config('request.jwt.claims', '${claims}', false); set role ${who.role};`);
  try {
    const r = await db.query(sql, params);
    return { ok: true, rows: r.rows as Record<string, unknown>[] };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  } finally {
    await db.exec('reset role; select set_config(\'request.jwt.claims\', \'\', false);');
  }
}

/** Run SQL as the database owner (setup and assertions about ground truth). Bypasses RLS like a superuser. */
export async function admin(db: PGlite, sql: string, params: unknown[] = []) {
  await db.exec('reset role;');
  return (await db.query(sql, params)).rows as Record<string, unknown>[];
}
