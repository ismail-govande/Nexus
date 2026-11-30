import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getConfig } from '../../config/index.js';
import { LlmUnavailableError, type Effort, type LlmMessage, type LlmProvider, type ProviderCheck } from './types.js';

/**
 * Uses the Claude Code CLI that is signed in on this Mac (`claude auth login`), in headless print mode.
 * Runs in an empty temporary folder with no project settings, no MCP servers, no session persistence,
 * and an explicit tool allow-list (none for chat; WebSearch + WebFetch for research).
 */
type RunResult = { result: string; isError: boolean; structured: unknown; searches: number | null; fetches: number | null; model: string };

function runClaude(args: string[], opts: { onText?: (d: string) => void; onEvent?: (e: Record<string, unknown>) => void; signal?: AbortSignal; timeoutMs?: number; stdin?: string }): Promise<RunResult> {
  const bin = getConfig().llm.claudeBin;
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-claude-'));
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['-p', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--setting-sources', '', '--strict-mcp-config', ...args], {
      cwd,
      env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: 'nexus' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let buf = '';
    let stderr = '';
    let final: RunResult | null = null;
    let stoppedBy: 'timeout' | 'abort' | null = null;
    const limitMs = opts.timeoutMs ?? 10 * 60 * 1000;
    const timer = setTimeout(() => {
      stoppedBy = 'timeout';
      child.kill('SIGTERM');
    }, limitMs);
    const abort = () => {
      stoppedBy = 'abort';
      child.kill('SIGTERM');
    };
    opts.signal?.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let ev: Record<string, unknown>;
        try {
          ev = JSON.parse(line);
        } catch {
          continue;
        }
        opts.onEvent?.(ev);
        if (ev.type === 'stream_event') {
          const e = ev.event as { type?: string; delta?: { type?: string; text?: string } };
          if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta' && e.delta.text) opts.onText?.(e.delta.text);
        }
        if (ev.type === 'result') {
          const usage = ev.usage as { server_tool_use?: { web_search_requests?: number; web_fetch_requests?: number } } | undefined;
          const models = Object.keys((ev.modelUsage as Record<string, unknown>) ?? {});
          final = {
            result: String(ev.result ?? ''),
            isError: !!ev.is_error,
            structured: ev.structured_output ?? null,
            searches: usage?.server_tool_use?.web_search_requests ?? null,
            fetches: usage?.server_tool_use?.web_fetch_requests ?? null,
            model: models[0] ?? getConfig().llm.model,
          };
        }
      }
    });
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new LlmUnavailableError(`Claude Code CLI not available (${e.message}). Install Claude Code or set NEXUS_LLM_PROVIDER=anthropic-api.`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', abort);
      fs.rmSync(cwd, { recursive: true, force: true });
      if (!final && stoppedBy === 'timeout') return reject(new Error(`Claude Code timed out after ${limitMs >= 60000 ? `${Math.round(limitMs / 60000)} minutes` : `${Math.round(limitMs / 1000)} seconds`} without returning a result (nothing from this request was saved)`));
      if (!final && stoppedBy === 'abort') return reject(new Error('Cancelled'));
      if (!final) return reject(new Error(`Claude Code exited (${code}) without a result${stderr ? `: ${stderr.slice(0, 300)}` : ''}`));
      if (final.isError) {
        if (/authenticat|log ?in|oauth|expired/i.test(final.result)) return reject(new LlmUnavailableError(`Claude Code is not signed in (${final.result}). Run \`claude auth login\` in Terminal.`));
        return reject(new Error(`Claude Code error: ${final.result}`));
      }
      resolve(final);
    });
    if (opts.stdin) child.stdin.write(opts.stdin);
    child.stdin.end();
  });
}

/** Claude Code takes one prompt; earlier turns are passed as a transcript inside it. */
function transcript(messages: LlmMessage[]): string {
  if (messages.length === 1) return messages[0].content;
  const earlier = messages.slice(0, -1).map((m) => `<${m.role}>\n${m.content}\n</${m.role}>`).join('\n');
  return `<conversation_so_far>\n${earlier}\n</conversation_so_far>\n\n<latest_user_message>\n${messages[messages.length - 1].content}\n</latest_user_message>`;
}

export class ClaudeCodeProvider implements LlmProvider {
  readonly id = 'claude-code' as const;

  async check(): Promise<ProviderCheck> {
    try {
      const r = await runClaude(['--model', getConfig().llm.model, '--tools', '', '--effort', 'low', '--max-turns', '1'], { stdin: 'Reply with exactly: OK', timeoutMs: 90000 });
      return { ok: /\bOK\b/.test(r.result), detail: `Claude Code CLI signed in · ${r.model}` };
    } catch (err) {
      return { ok: false, detail: (err as Error).message };
    }
  }

  async stream(opts: { system: string; messages: LlmMessage[]; effort?: Effort; onText: (d: string) => void; signal?: AbortSignal }) {
    const r = await runClaude(['--model', getConfig().llm.model, '--system-prompt', opts.system, '--tools', '', '--include-partial-messages', '--effort', opts.effort ?? getConfig().llm.chatEffort, '--max-turns', '1'], {
      stdin: transcript(opts.messages),
      onText: opts.onText,
      signal: opts.signal,
      timeoutMs: 5 * 60 * 1000,
    });
    return { text: r.result, model: r.model };
  }

  async json<T>(opts: { system: string; messages: LlmMessage[]; schema: Record<string, unknown>; effort?: Effort; signal?: AbortSignal }): Promise<T> {
    const r = await runClaude(['--model', getConfig().llm.model, '--system-prompt', opts.system, '--tools', '', '--json-schema', JSON.stringify(opts.schema), '--effort', opts.effort ?? 'low'], {
      stdin: transcript(opts.messages),
      signal: opts.signal,
      timeoutMs: 3 * 60 * 1000,
    });
    return (r.structured ?? JSON.parse(r.result)) as T;
  }

  async research<T>(opts: { system: string; prompt: string; schema: Record<string, unknown>; effort?: Effort; maxSearches?: number; timeoutMs?: number; onProgress?: (n: string) => void; signal?: AbortSignal }) {
    let searches = 0;
    let fetches = 0;
    const r = await runClaude(
      ['--model', getConfig().llm.model, '--system-prompt', opts.system, '--tools', 'WebSearch', 'WebFetch', '--allowedTools', 'WebSearch', 'WebFetch', '--json-schema', JSON.stringify(opts.schema), '--effort', opts.effort ?? 'high'],
      {
        stdin: opts.maxSearches ? `${opts.prompt}\n\nSearch budget: use at most ${opts.maxSearches} web searches in total, then stop and return what you have.` : opts.prompt,
        signal: opts.signal,
        timeoutMs: opts.timeoutMs ?? 25 * 60 * 1000,
        onEvent: (ev) => {
          if (ev.type !== 'assistant') return;
          const content = ((ev.message as { content?: { type: string; name?: string; input?: Record<string, unknown> }[] })?.content ?? []) as { type: string; name?: string; input?: Record<string, unknown> }[];
          for (const b of content) {
            if (b.type !== 'tool_use') continue;
            if (b.name === 'WebSearch') {
              searches++;
              opts.onProgress?.(`search: ${String(b.input?.query ?? '').slice(0, 120)}`);
            } else if (b.name === 'WebFetch') {
              fetches++;
              opts.onProgress?.(`open: ${String(b.input?.url ?? '').slice(0, 140)}`);
            }
          }
        },
      },
    );
    const data = (r.structured ?? JSON.parse(r.result)) as T;
    // The CLI's own usage block reports 0 for its client-side WebSearch/WebFetch tools, so take the larger count
    return { data, searches: Math.max(r.searches ?? 0, searches), fetches: Math.max(r.fetches ?? 0, fetches) };
  }
}
