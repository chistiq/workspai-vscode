import { isAIProviderQuotaExhausted } from '../contracts/aiProviderQuota.js';

export class AIProviderConfigurationError extends Error {}

export function aiProviderTerminalReason(error: unknown) {
  if (isAIProviderQuotaExhausted(error)) {
    return 'ai-provider-quota';
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/AI (?:model|tool) request timed out/i.test(message)) {
    return 'ai-provider-timeout';
  }
  if (
    error instanceof AIProviderConfigurationError ||
    /request failed:|AI provider|provider request|fetch failed|network(?: error)?|econn(?:reset|refused)|etimedout|invalid_api_key|incorrect api key|no (?:VS Code|AI) language model/i.test(
      message
    )
  ) {
    return 'ai-provider-unavailable';
  }
  return undefined;
}

export function cloudflareWorkersAIBaseUrl(accountId: string): string {
  return /^[a-f0-9]{32}$/i.test(accountId)
    ? `https://api.cloudflare.com/client/v4/accounts/${accountId.toLowerCase()}/ai/v1`
    : '';
}

export function isAILoopbackHost(hostname: string): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
}

export function validateAIProviderBaseUrl(baseUrl: string): string | null {
  if (!baseUrl.trim()) {
    return 'Base URL is missing.';
  }
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      return 'Base URL must use HTTP or HTTPS.';
    }
    if (url.username || url.password || url.search || url.hash) {
      return 'Base URL cannot contain credentials, query parameters, or a fragment.';
    }
    if (url.protocol === 'http:' && !isAILoopbackHost(url.hostname)) {
      return 'HTTP AI providers are only allowed for localhost.';
    }
    return null;
  } catch {
    return 'Base URL is not a valid URL.';
  }
}
