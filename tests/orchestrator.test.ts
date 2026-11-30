import { describe, expect, it } from 'vitest';
import { useTempData } from './helpers.js';

useTempData();
const { getDb } = await import('../packages/database/index.js');
const O = await import('../packages/agent-orchestrator/orchestrator.js');
const M = await import('../packages/agent-orchestrator/memory.js');
const { setLlmProviderForTests } = await import('../packages/integrations/llm/index.js');

const user = { kind: 'user' as const, id: 'u1', role: 'owner' as const };

describe('orchestrator offline mode', () => {
  it('answers from the database when Claude is not connected, and says so', async () => {
    getDb();
    setLlmProviderForTests(null);
    const events: { type: string; mode?: string; text?: string }[] = [];
    await O.handleChat({ conversationId: null, text: 'which integrations are connected?', user, emit: (e) => events.push(e as never), signal: new AbortController().signal });
    const done = events.find((e) => e.type === 'done');
    expect(done?.mode).toBe('offline');
    expect(events.filter((e) => e.type === 'delta').map((e) => e.text).join('')).toMatch(/offline command mode/i);
  });
  it('persists conversations and can search them', async () => {
    expect(O.listConversations().length).toBe(1);
    expect(O.listConversations('integrations').length).toBe(1);
    expect(O.listConversations('zzzz').length).toBe(0);
  });
});

describe('memory', () => {
  it('stores facts and refuses anything that looks like a secret', () => {
    expect(M.remember('fact', 'Prefer architecture firms in Texas', 'user:u1').id).toBeTruthy();
    expect(() => M.remember('fact', 'my api key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz', 'user:u1')).toThrow();
    expect(() => M.remember('fact', 'password: hunter2hunter2', 'user:u1')).toThrow();
    expect(M.recall(10).length).toBe(1);
  });
});
