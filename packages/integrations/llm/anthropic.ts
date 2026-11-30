import Anthropic from '@anthropic-ai/sdk';
import { getConfig } from '../../config/index.js';
import { LlmUnavailableError, type Effort, type LlmMessage, type LlmProvider, type ProviderCheck } from './types.js';

/**
 * Official Anthropic SDK provider. Credentials resolve the SDK's way (ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN,
 * or an `ant auth login` profile). Server-side refusal fallbacks are enabled ("default" routing).
 */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

export class AnthropicApiProvider implements LlmProvider {
  readonly id = 'anthropic-api' as const;
  private client: Anthropic | null = null;

  private get sdk(): Anthropic {
    if (!this.client) this.client = new Anthropic({ maxRetries: 2 });
    return this.client;
  }

  private model() {
    return getConfig().llm.model;
  }

  async check(): Promise<ProviderCheck> {
    try {
      const m = await this.sdk.models.retrieve(this.model());
      return { ok: true, detail: `Anthropic API reachable · ${m.display_name ?? m.id}` };
    } catch (err) {
      return { ok: false, detail: describe(err) };
    }
  }

  async stream(opts: { system: string; messages: LlmMessage[]; effort?: Effort; onText: (d: string) => void; signal?: AbortSignal }) {
    try {
      const stream = this.sdk.beta.messages.stream(
        {
          model: this.model(),
          max_tokens: 64000,
          betas: [FALLBACK_BETA],
          fallbacks: 'default',
          output_config: { effort: opts.effort ?? getConfig().llm.chatEffort },
          system: opts.system,
          messages: opts.messages,
        } as unknown as Anthropic.Beta.Messages.MessageCreateParamsStreaming,
        { signal: opts.signal },
      );
      stream.on('text', (t) => opts.onText(t));
      const msg = await stream.finalMessage();
      if (msg.stop_reason === 'refusal') throw new Error('Claude declined this request');
      const text = msg.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
      return { text, model: msg.model };
    } catch (err) {
      throw wrap(err);
    }
  }

  async json<T>(opts: { system: string; messages: LlmMessage[]; schema: Record<string, unknown>; effort?: Effort; signal?: AbortSignal }): Promise<T> {
    try {
      const msg = await this.sdk.beta.messages.create(
        {
          model: this.model(),
          max_tokens: 16000,
          betas: [FALLBACK_BETA],
          fallbacks: 'default',
          output_config: { effort: opts.effort ?? 'low', format: { type: 'json_schema', schema: opts.schema } },
          system: opts.system,
          messages: opts.messages,
        } as unknown as Anthropic.Beta.Messages.MessageCreateParamsNonStreaming,
        { signal: opts.signal },
      );
      if (msg.stop_reason === 'refusal') throw new Error('Claude declined this request');
      const text = msg.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
      return JSON.parse(text) as T;
    } catch (err) {
      throw wrap(err);
    }
  }

  async research<T>(opts: { system: string; prompt: string; schema: Record<string, unknown>; effort?: Effort; maxSearches?: number; timeoutMs?: number; onProgress?: (n: string) => void; signal?: AbortSignal }) {
    const tools = [
      { type: 'web_search_20260209', name: 'web_search', max_uses: opts.maxSearches ?? 40 },
      { type: 'web_fetch_20260209', name: 'web_fetch', max_uses: opts.maxSearches ?? 40 },
    ];
    const messages: Anthropic.Beta.Messages.BetaMessageParam[] = [{ role: 'user', content: opts.prompt }];
    let searches = 0;
    let fetches = 0;
    try {
      for (let turn = 0; turn < 12; turn++) {
        const stream = this.sdk.beta.messages.stream(
          {
            model: this.model(),
            max_tokens: 64000,
            betas: [FALLBACK_BETA],
            fallbacks: 'default',
            output_config: { effort: opts.effort ?? 'high', format: { type: 'json_schema', schema: opts.schema } },
            system: opts.system,
            tools,
            messages,
          } as unknown as Anthropic.Beta.Messages.MessageCreateParamsStreaming,
          { signal: opts.signal, timeout: opts.timeoutMs ?? 20 * 60 * 1000 },
        );
        const msg = await stream.finalMessage();
        const use = (msg.usage as unknown as { server_tool_use?: { web_search_requests?: number; web_fetch_requests?: number } }).server_tool_use;
        searches += use?.web_search_requests ?? 0;
        fetches += use?.web_fetch_requests ?? 0;
        opts.onProgress?.(`web searches so far: ${searches}, pages fetched: ${fetches}`);
        if (msg.stop_reason === 'pause_turn') {
          messages.push({ role: 'assistant', content: msg.content });
          continue;
        }
        if (msg.stop_reason === 'refusal') throw new Error('Claude declined this research request');
        const text = msg.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
        return { data: JSON.parse(text) as T, searches, fetches };
      }
      throw new Error('Research did not finish within 12 continuation turns');
    } catch (err) {
      throw wrap(err);
    }
  }
}

function describe(err: unknown): string {
  if (err instanceof Anthropic.AuthenticationError) return 'Anthropic API: authentication failed — set ANTHROPIC_API_KEY in .env (or sign in with `ant auth login`).';
  if (err instanceof Anthropic.PermissionDeniedError) return `Anthropic API: permission denied — ${err.message}`;
  if (err instanceof Anthropic.NotFoundError) return `Anthropic API: model ${getConfig().llm.model} not found for this account.`;
  if (err instanceof Anthropic.RateLimitError) return 'Anthropic API: rate limited — try again shortly.';
  if (err instanceof Anthropic.APIConnectionError) return 'Anthropic API: network connection failed.';
  if (err instanceof Anthropic.APIError) return `Anthropic API error ${err.status}: ${err.message}`;
  const msg = (err as Error)?.message ?? String(err);
  if (/credential|api key|apiKey|authentication/i.test(msg)) return 'Anthropic API: no credentials — set ANTHROPIC_API_KEY in .env.';
  return `Anthropic API: ${msg}`;
}

function wrap(err: unknown): Error {
  if (err instanceof Anthropic.AuthenticationError || /credential|api key|apiKey/i.test((err as Error)?.message ?? '')) return new LlmUnavailableError(describe(err));
  return err instanceof Error ? new Error(describe(err)) : new Error(String(err));
}
