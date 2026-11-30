import { describe, expect, it } from 'vitest';
import { useTempData } from './helpers.js';

useTempData();
const A = await import('../apps/backend/src/auth.js');
const { getDb } = await import('../packages/database/index.js');

describe('auth', () => {
  it('hashes with scrypt and verifies', () => {
    const h = A.hashPassword('Correct-horse-9');
    expect(h).not.toContain('Correct-horse-9');
    expect(A.verifyPassword('Correct-horse-9', h)).toBe(true);
    expect(A.verifyPassword('wrong-password-1', h)).toBe(false);
  });
  it('enforces password strength', () => {
    expect(A.validatePasswordStrength('short1')).toBeTruthy();
    expect(A.validatePasswordStrength('onlyletterslong')).toBeTruthy();
    expect(A.validatePasswordStrength('Long-enough-pass1')).toBeNull();
  });
  it('creates the owner once and stores only a hash of the session token', () => {
    getDb();
    const owner = A.createOwner('owner', 'Long-enough-pass1');
    expect(owner.role).toBe('owner');
    expect(() => A.createOwner('second', 'Long-enough-pass1')).toThrow();
    const token = A.createSession(owner.id);
    expect(A.userForSession(token)?.id).toBe(owner.id);
    const stored = getDb().prepare('SELECT id_hash FROM sessions').all() as { id_hash: string }[];
    expect(stored.every((s) => s.id_hash !== token)).toBe(true);
    A.destroySession(token);
    expect(A.userForSession(token)).toBeNull();
    expect(A.userForSession(undefined)).toBeNull();
  });
  it('rate-limits repeated login attempts', () => {
    let limited = false;
    for (let i = 0; i < 12; i++) limited = A.loginRateLimited('ip-1') || limited;
    expect(limited).toBe(true);
    expect(A.loginRateLimited('ip-2')).toBe(false);
  });
});
