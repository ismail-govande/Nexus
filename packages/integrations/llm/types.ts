export type LlmMessage = { role: 'user' | 'assistant'; content: string };
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export type ProviderId = 'anthropic-api' | 'claude-code';

export type ProviderCheck = { ok: boolean; detail: string };

export interface LlmProvider {
  readonly id: ProviderId;
  /** Cheap check that credentials work (no or minimal token use). */
  check(): Promise<ProviderCheck>;
  /** Streams a plain-text answer. */
  stream(opts: { system: string; messages: LlmMessage[]; effort?: Effort; onText: (delta: string) => void; signal?: AbortSignal }): Promise<{ text: string; model: string }>;
  /** Returns an object matching the JSON Schema (structured output). */
  json<T>(opts: { system: string; messages: LlmMessage[]; schema: Record<string, unknown>; effort?: Effort; signal?: AbortSignal }): Promise<T>;
  /**
   * Public-web research with web search + fetch tools. Returns the model's final answer, which must
   * match `schema`. Used by the lead hunter. Never used to contact anyone.
   */
  research<T>(opts: { system: string; prompt: string; schema: Record<string, unknown>; effort?: Effort; maxSearches?: number; timeoutMs?: number; onProgress?: (note: string) => void; signal?: AbortSignal }): Promise<{ data: T; searches: number | null; fetches: number | null }>;
}

export class LlmUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmUnavailableError';
  }
}
