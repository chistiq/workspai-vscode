import { validateAIProviderBaseUrl } from './aiProviderConfiguration.js';
import { ollamaLocalEndpoint } from './ollamaModelOperations.js';
import { isLocalModelId } from '../contracts/localModels.js';

export type OllamaModelDiscovery =
  | { status: 'ready'; models: string[] }
  | { status: 'unavailable'; reason: string };

const MAX_RESPONSE_BYTES = 256 * 1024;

/** Probe only Ollama's local inventory. This endpoint takes neither credentials nor prompts. */
export async function discoverOllamaModels(baseUrl: string): Promise<OllamaModelDiscovery> {
  if (validateAIProviderBaseUrl(baseUrl)) {
    return {
      status: 'unavailable',
      reason: 'Save a valid Ollama base URL before detecting models.',
    };
  }
  const endpoint = ollamaLocalEndpoint(baseUrl, 'tags');
  if (!endpoint) {
    return {
      status: 'unavailable',
      reason:
        'Detection requires a standard localhost Ollama endpoint. For a custom endpoint, enter the model ID manually.',
    };
  }
  try {
    const response = await fetch(endpoint, {
      redirect: 'error',
      signal: AbortSignal.timeout(4_000),
      headers: { accept: 'application/json' },
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return {
        status: 'unavailable',
        reason: `The Ollama model list returned HTTP ${response.status}. Confirm the server address and try again.`,
      };
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    let json = '';
    try {
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
        const { value } = chunk;
        bytes += value.byteLength;
        if (bytes > MAX_RESPONSE_BYTES) {
          await reader.cancel();
          return {
            status: 'unavailable',
            reason: 'The Ollama model list exceeded the discovery size limit.',
          };
        }
        json += decoder.decode(value, { stream: true });
      }
    } finally {
      reader.releaseLock();
    }

    const result = JSON.parse(json + decoder.decode()) as { models?: unknown } | null;
    if (!Array.isArray(result?.models)) {
      return { status: 'unavailable', reason: 'The server did not return an Ollama model list.' };
    }
    const models = new Set<string>();
    for (const entry of result.models) {
      if (!entry || typeof entry !== 'object' || entry.remote_host || entry.remote_model) {
        continue;
      }
      const id: unknown = entry.model || entry.name;
      if (isLocalModelId(id)) {
        models.add(id);
      }
    }
    return { status: 'ready', models: [...models].sort() };
  } catch (error) {
    return {
      status: 'unavailable',
      reason:
        error instanceof SyntaxError
          ? 'The server did not return an Ollama model list.'
          : 'Could not reach Ollama. Start Ollama on the extension host, then try again.',
    };
  }
}
