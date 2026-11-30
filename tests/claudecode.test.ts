import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { useTempData } from './helpers.js';

useTempData();
// A fake `claude` binary so the provider's process handling can be tested without a real research run.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-fake-claude-'));
const bin = path.join(dir, 'claude');
fs.writeFileSync(
  bin,
  `#!/bin/sh
cat > /dev/null
case "$FAKE_MODE" in
  hang) exec sleep 30 ;;
  ok)
    echo '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"WebSearch","input":{"query":"q1"}},{"type":"tool_use","name":"WebSearch","input":{"query":"q2"}},{"type":"tool_use","name":"WebFetch","input":{"url":"https://x.example"}}]}}'
    echo '{"type":"result","is_error":false,"result":"{}","structured_output":{"candidates":[],"limitations":[]},"usage":{"server_tool_use":{"web_search_requests":0,"web_fetch_requests":0}},"modelUsage":{"m":{}}}'
    ;;
  crash) echo boom >&2; exit 3 ;;
esac
`,
  { mode: 0o755 },
);
process.env.NEXUS_CLAUDE_BIN = bin;
const { ClaudeCodeProvider } = await import('../packages/integrations/llm/claudeCode.js');
const run = (extra: Record<string, unknown> = {}) => new ClaudeCodeProvider().research({ system: 's', prompt: 'p', schema: {}, ...extra });

describe('Claude Code provider process handling', () => {
  it('says "timed out" (not "exited 143") when the time limit stops the run', async () => {
    process.env.FAKE_MODE = 'hang';
    await expect(run({ timeoutMs: 300 })).rejects.toThrow(/timed out after \d+ seconds without returning a result/);
  });
  it('reports a user cancel as Cancelled', async () => {
    process.env.FAKE_MODE = 'hang';
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 150);
    await expect(run({ timeoutMs: 10_000, signal: ac.signal })).rejects.toThrow(/^Cancelled$/);
  });
  it('still reports a genuine crash with its exit code and stderr', async () => {
    process.env.FAKE_MODE = 'crash';
    await expect(run({ timeoutMs: 5_000 })).rejects.toThrow(/exited \(3\) without a result: boom/);
  });
  it('counts searches and page opens itself when the CLI usage block reports 0', async () => {
    process.env.FAKE_MODE = 'ok';
    const r = await run({ timeoutMs: 5_000 });
    expect(r.searches).toBe(2);
    expect(r.fetches).toBe(1);
  });
});
