import { afterEach, describe, expect, it, vi } from 'vitest';
import { changeOllamaModel, ollamaLocalEndpoint } from '../core/ollamaModelOperations.js';

const settings = {
  baseUrl: 'http://127.0.0.1:11434/v1',
  model: 'qwen3.5:4b-q4_K_M',
  operation: 'pull' as const,
};

describe('Ollama model operations', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('only derives operations on saved loopback endpoints', () => {
    expect(ollamaLocalEndpoint(settings.baseUrl, 'pull')?.pathname).toBe('/api/pull');
    expect(ollamaLocalEndpoint('https://remote.example/v1', 'delete')).toBeUndefined();
    expect(ollamaLocalEndpoint('http://localhost:11434/v1?token=value', 'tags')).toBeUndefined();
    expect(ollamaLocalEndpoint('http://localhost:11434/proxy', 'tags')).toBeUndefined();
  });

  it('streams split progress records and requires the final Ollama confirmation', async () => {
    const fetch = vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              const encoder = new TextEncoder();
              controller.enqueue(
                encoder.encode('{"status":"pulling","digest":"sha256:abc","total":10,')
              );
              controller.enqueue(encoder.encode('"completed":5}\n{"status":"success"}\n'));
              controller.close();
            },
          })
        )
    );
    vi.stubGlobal('fetch', fetch);
    const onProgress = vi.fn();
    await changeOllamaModel({ ...settings, onProgress, signal: new AbortController().signal });
    expect(onProgress).toHaveBeenCalledWith({ completed: 5, total: 10 });
    expect(fetch).toHaveBeenCalledWith(
      new URL('http://127.0.0.1:11434/api/pull'),
      expect.objectContaining({
        redirect: 'error',
        body: JSON.stringify({ model: settings.model, stream: true }),
      })
    );
  });

  it.each(['{"status":"verifying digest"}', '{"error":"private error"}'])(
    'reports an incomplete download as a failure',
    async (body) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(body))
      );
      await expect(
        changeOllamaModel({
          ...settings,
          onProgress: vi.fn(),
          signal: new AbortController().signal,
        })
      ).rejects.toThrow();
    }
  );

  it('accepts a successful empty delete response', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    await changeOllamaModel({
      ...settings,
      operation: 'remove',
      onProgress: vi.fn(),
      signal: new AbortController().signal,
    });
    expect(fetch).toHaveBeenCalledWith(
      new URL('http://127.0.0.1:11434/api/delete'),
      expect.objectContaining({ method: 'DELETE', body: JSON.stringify({ model: settings.model }) })
    );
  });
});
