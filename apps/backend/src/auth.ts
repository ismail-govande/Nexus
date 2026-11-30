import crypto from 'node:crypto';
import { getDb, newId } from '../../../packages/database/index.js';
import { nowIso } from '../../../packages/config/index.js';
import type { Role } from '../../../packages/shared-types/index.js';

/** scrypt password hashing (N=2^15, r=8, p=1, 64-byte key, 16-byte salt) — no native dependency. */
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(password.normalize('NFKC'), salt, 64, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [alg, N, r, p, saltB64, keyB64] = stored.split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(keyB64, 'base64');
  const key = crypto.scryptSync(password.normalize('NFKC'), Buffer.from(saltB64, 'base64'), expected.length, { N: Number(N), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem });
  return crypto.timingSafeEqual(key, expected);
}

export function validatePasswordStrength(password: string): string | null {
  if (password.length < 10) return 'Use at least 10 characters';
  if (!/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) return 'Use letters and at least one number';
  return null;
}

export type UserRow = { id: string; username: string; password_hash: string; role: Role; created_at: string; last_login_at: string | null };

export function userCount(): number {
  return (getDb().prepare('SELECT COUNT(*) n FROM users').get() as { n: number }).n;
}

/** First-run only: creates the owner account. Refused once any user exists. */
export function createOwner(username: string, password: string): UserRow {
  if (userCount() > 0) throw new Error('NEXUS is already set up');
  const weak = validatePasswordStrength(password);
  if (weak) throw new Error(weak);
  if (!/^[a-zA-Z0-9._-]{3,32}$/.test(username)) throw new Error('Username: 3–32 letters, numbers, . _ -');
  const id = newId('usr');
  getDb().prepare('INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)').run(id, username, hashPassword(password), 'owner', nowIso());
  return getDb().prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow;
}

export function findUser(username: string): UserRow | undefined {
  return getDb().prepare('SELECT * FROM users WHERE username = ?').get(username) as UserRow | undefined;
}

const SESSION_DAYS = 14;
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/** Returns the raw session token (sent once as an httpOnly cookie); only its hash is stored. */
export function createSession(userId: string, userAgent?: string): string {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = new Date();
  getDb()
    .prepare('INSERT INTO sessions (id_hash, user_id, created_at, expires_at, last_seen_at, user_agent) VALUES (?, ?, ?, ?, ?, ?)')
    .run(sha(token), userId, now.toISOString(), new Date(now.getTime() + SESSION_DAYS * 86400000).toISOString(), now.toISOString(), userAgent?.slice(0, 200) ?? null);
  getDb().prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now.toISOString(), userId);
  return token;
}

export function userForSession(token: string | undefined): UserRow | null {
  if (!token) return null;
  const row = getDb().prepare('SELECT s.expires_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?').get(sha(token)) as (UserRow & { expires_at: string }) | undefined;
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    getDb().prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha(token));
    return null;
  }
  getDb().prepare('UPDATE sessions SET last_seen_at = ? WHERE id_hash = ?').run(nowIso(), sha(token));
  const { expires_at: _e, ...user } = row;
  return user;
}

export function destroySession(token: string | undefined): void {
  if (token) getDb().prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha(token));
}

/** Simple sliding-window limiter for login attempts (per process). */
const attempts = new Map<string, number[]>();
export function loginRateLimited(key: string, max = 8, windowMs = 10 * 60 * 1000): boolean {
  const now = Date.now();
  const list = (attempts.get(key) ?? []).filter((t) => now - t < windowMs);
  list.push(now);
  attempts.set(key, list);
  return list.length > max;
}
