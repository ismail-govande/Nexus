import { describe, expect, it } from 'vitest';
import { fakeNet, fixtureCandidate, useTempData } from './helpers.js';

// Own database: the loop saves leads and run rows
useTempData();
const { getDb } = await import('../packages/database/index.js');
const { runLeadGeneration, listRuns } = await import('../packages/lead-generation/run.js');
const { setLlmProviderForTests } = await import('../packages/integrations/llm/index.js');

type Step = 'ok' | 'limit' | 'timeout';
/** A fake researcher that plays back one scripted outcome per batch. Fixtures only — never a real business. */
function fakeResearcher(script: Step[]) {
  let call = 0;
  return {
    calls: () => call,
    provider: {
      id: 'claude-code' as const,
      check: async () => ({ ok: true, detail: 'fake' }),
      stream: async () => ({ text: '', model: 'fake' }),
      json: async () => ({}) as never,
      research: async () => {
        const step = script[call++] ?? 'limit';
        if (step === 'limit') throw new Error("Claude Code error: You've hit your session limit · resets 9:30pm (Asia/Calcutta)");
        if (step === 'timeout') throw new Error('Claude Code timed out after 25 minutes without returning a result');
        const n = call;
        return {
          data: { candidates: [fixtureCandidate({ name: `Fixture Loop Business ${n}`, phone: `(512) 555-01${String(n).padStart(2, '0')}`, instagramUrl: `https://instagram.com/fixture.loop.${n}` })], limitations: [] },
          searches: 3,
          fetches: 2,
        };
      },
    },
  };
}
const ctx = () => ({ taskId: 'task_test', signal: new AbortController().signal, log: () => {}, progress: () => {} });
const run = (maxBatches = 5) => runLeadGeneration({ target: 3, maxBatches, perBatch: 3, kind: 'manual' }, ctx(), { net: fakeNet() });

describe('lead run loop', () => {
  it('stops at a usage limit instead of burning through every remaining market', async () => {
    getDb();
    const f = fakeResearcher(['limit']);
    setLlmProviderForTests(f.provider as never);
    await expect(run(5)).rejects.toThrow(/usage limit reached/i);
    expect(f.calls()).toBe(1); // not 5
    const r = listRuns(1)[0];
    expect(r.status).toBe('failed');
    expect(r.batches).toBe(0);
    expect(r.errors.join(' ')).toMatch(/usage limit/i);
  });

  it('keeps the leads from completed batches when the limit hits later, and counts only completed batches', async () => {
    const f = fakeResearcher(['ok', 'limit']);
    setLlmProviderForTests(f.provider as never);
    await expect(run(5)).rejects.toThrow(/1 batch\(es\) had completed/);
    expect(f.calls()).toBe(2);
    const r = listRuns(1)[0];
    expect(r.status).toBe('failed');
    expect(r.batches).toBe(1);
    expect(r.researched).toBe(1);
    expect(r.qualified).toBe(1); // saved before the limit hit
  });

  it('a timed-out batch is skipped (it is not a limit) and is not counted as completed', async () => {
    const f = fakeResearcher(['timeout', 'ok', 'ok', 'ok']);
    setLlmProviderForTests(f.provider as never);
    const res = (await run(4)) as { qualified: number; batches: number; target: number };
    expect(f.calls()).toBe(4);
    const r = listRuns(1)[0];
    expect(r.batches).toBe(3); // 4 attempted, 1 timed out
    expect(r.errors.join(' ')).toMatch(/timed out/);
    expect(res.qualified).toBe(3);
    expect(r.status).toBe('succeeded');
  });

  it('reports "failed", not "partial", when no batch returned anything', async () => {
    const f = fakeResearcher(['timeout', 'timeout']);
    setLlmProviderForTests(f.provider as never);
    await run(2);
    const r = listRuns(1)[0];
    expect(r.status).toBe('failed');
    expect(r.batches).toBe(0);
    expect(r.researched).toBe(0);
  });
});
