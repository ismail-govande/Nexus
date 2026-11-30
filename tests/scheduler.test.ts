import { afterAll, describe, expect, it } from 'vitest';
import { useTempData } from './helpers.js';

useTempData();
const { getDb } = await import('../packages/database/index.js');
const Sch = await import('../packages/automation/scheduler.js');

describe('scheduler', () => {
  it('creates the daily 9:00 AM Asia/Kolkata automation', () => {
    getDb();
    Sch.ensureDefaultAutomations();
    const a = Sch.listAutomations().find((x) => x.id === 'daily-lead-generation')!;
    expect(a.cron).toBe('0 9 * * *');
    expect(a.timezone).toBe('Asia/Kolkata');
    expect(a.args).toMatchObject({ target: 20 });
    expect(new Date(a.nextRun!).toISOString().slice(11, 16)).toBe('03:30'); // 09:00 IST
  });
  it('rejects an invalid cron expression', () => {
    expect(() => Sch.updateAutomation('daily-lead-generation', { cron: 'not a cron' }, 'user:test')).toThrow();
  });
  it('records a missed run instead of silently running or pretending it ran', () => {
    const db = getDb();
    db.prepare("UPDATE automations SET created_at = '2020-01-01T00:00:00.000Z' WHERE id = 'daily-lead-generation'").run();
    const missed = Sch.recordMissedRuns();
    expect(missed.length).toBeGreaterThan(0);
    const rows = db.prepare("SELECT status FROM automation_executions WHERE automation_id = 'daily-lead-generation'").all() as { status: string }[];
    expect(rows.every((r) => r.status === 'missed')).toBe(true);
    expect(Sch.recordMissedRuns().length).toBe(0); // idempotent
  });
  afterAll(() => Sch.stopScheduler());
});
