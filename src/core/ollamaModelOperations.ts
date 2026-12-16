import { isAILoopbackHost, validateAIProviderBaseUrl } from './aiProviderConfiguration.js';
import type { LocalModelProgress } from '../contracts/localModels.js';

export function ollamaLocalEndpoint(
  baseUrl: string,
  operation: 'tags' | 'pull' | 'delete'
): URL | undefined {
  if (validateAIProviderBaseUrl(baseUrl)) {
    return undefined;
  }
  const endpoint = new URL(baseUrl);
  if (
    !isAILoopbackHost(endpoint.hostname) ||
    !/^\/(?:v1(?:\/chat\/completions)?\/?)?$/.test(endpoint.pathname)
  ) {
    return undefined;
  }
  endpoint.pathname = `/api/${operation}`;
  return endpoint;
}

export async function changeOllamaModel(input: {
  baseUrl: string;
  model: string;
  operation: 'pull' | 'remove';
  signal: AbortSignal;
  onProgress: (progress: LocalModelProgress) => void;
}): Promise<void> {
  const pulling = input.operation === 'pull';
  const endpoint = ollamaLocalEndpoint(input.baseUrl, pulling ? 'pull' : 'delete');
  if (!endpoint) {
    throw new Error('Model management requires a saved loopback Ollama endpoint.');
  }
  const response = await fetch(endpoint, {
    method: pulling ? 'POST' : 'DELETE',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: input.model, ...(pulling ? { stream: true } : {}) }),
    signal: input.signal,
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    if (!response.ok || pulling) {
      throw new Error('Ollama did not complete the model operation.');
    }
    return;
  }
  if (!pulling) {
    await response.body.cancel();
    return;
  }

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const layers = new Map<string, LocalModelProgress>();
  let pending = '';
  let complete = false;
  let lastProgress = 0;
  const consume = (line: string) => {
    if (!line.trim()) {
      return;
    }
    const value = JSON.parse(line) as Record<string, unknown> | null;
    if (!value || value.error || typeof value.status !== 'string' || complete) {
      throw new Error('Ollama reported a failed or invalid download.');
    }
    complete = value.status === 'success';
    const { digest, total, completed } = value;
    if (
      typeof digest === 'string' &&
      /^[a-z0-9:]{1,80}$/i.test(digest) &&
      typeof total === 'number' &&
      Number.isSafeInteger(total) &&
      total > 0 &&
      typeof completed === 'number' &&
      Number.isSafeInteger(completed) &&
      completed >= 0 &&
      completed <= total
    ) {
      if (!layers.has(digest) && layers.size >= 128) {
        throw new Error('Ollama returned too many download layers.');
      }
      layers.set(digest, { total, completed });
      const now = Date.now();
      if (now - lastProgress >= 200) {
        lastProgress = now;
        input.onProgress(
          [...layers.values()].reduce(
            (sum, layer) => ({
              total: sum.total + layer.total,
              completed: sum.completed + layer.completed,
            }),
            { total: 0, completed: 0 }
          )
        );
      }
    }
  };
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      pending += chunk.value;
      let newline: number;
      while ((newline = pending.indexOf('\n')) >= 0 && newline <= 16_384) {
        consume(pending.slice(0, newline));
        pending = pending.slice(newline + 1);
      }
      if (pending.length > 16_384) {
        throw new Error('Ollama returned an oversized status record.');
      }
    }
    consume(pending);
    if (!complete) {
      throw new Error('The model download ended before Ollama confirmed completion.');
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
