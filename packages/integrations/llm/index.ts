import { getConfig } from '../../config/index.js';
import { getDb } from '../../database/index.js';
import { AnthropicApiProvider } from './anthropic.js';
import { ClaudeCodeProvider } from './claudeCode.js';
import { LlmUnavailableError, type LlmProvider, type ProviderId } from './types.js';

export * from './types.js';

const providers: Record<ProviderId, LlmProvider> = {
  'anthropic-api': new AnthropicApiProvider(),
  'claude-code': new ClaudeCodeProvider(),
};

let override: LlmProvider | null = null;
/** Tests inject a fake provider here. Never used in production code paths. */
export function setLlmProviderForTests(p: LlmProvider | null) {
  override = p;
}

function lastCheck(key: string): { status: string } | undefined {
  return getDb().prepare('SELECT status FROM integration_status WHERE key = ?').get(key) as { status: string } | undefined;
}

/**
 * Picks the provider: explicit setting, or "auto" = the Anthropic API when credentials exist,
 * otherwise Claude Code when its last check succeeded. Throws LlmUnavailableError when neither works.
 */
export function getLlm(): LlmProvider {
  if (override) return override;
  const cfg = getConfig().llm;
  if (cfg.provider === 'anthropic-api') return providers['anthropic-api'];
  if (cfg.provider === 'claude-code') return providers['claude-code'];
  if (cfg.anthropicKeySet || lastCheck('anthropic-api')?.status === 'connected') return providers['anthropic-api'];
  if (lastCheck('claude-code')?.status === 'connected') return providers['claude-code'];
  throw new LlmUnavailableError(
    'NEXUS is not connected to Claude yet. Either run `claude auth login` in Terminal and press "Test" on Claude Code in Settings → Integrations, or add ANTHROPIC_API_KEY to .env and restart the backend.',
  );
}

export function providerById(id: ProviderId): LlmProvider {
  return override ?? providers[id];
}
