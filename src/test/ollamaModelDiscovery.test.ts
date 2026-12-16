import { afterEach, describe, expect, it, vi } from 'vitest';
import { discoverOllamaModels } from '../core/ollamaModelDiscovery.js';

describe('Ollama model discovery', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses the loopback inventory endpoint without prompts or credentials and filters cloud entries', async () => {
    const fetch = vi.fn(async () =>
      Response.json({
        models: [
          { model: 'qwen3.5:9b' },
          { name: 'gpt-oss:20b' },
          { name: 'qwen3.5:9b' },
          { name: 'qwen3.5:397b-cloud' },
          { name: 'remote:latest', remote_host: 'https://ollama.com' },
          { name: 'requires-sign-in', remote_model: 'remote' },
          { name: 'invalid id' },
        ],
      })
    );
    vi.stubGlobal('fetch', fetch);
    await expect(discoverOllamaModels('http://[::1]:11434/v1/chat/completions')).resolves.toEqual({
      status: 'ready',
      models: ['gpt-oss:20b', 'qwen3.5:9b'],
    });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(new URL('http://[::1]:11434/api/tags'), {
      redirect: 'error',
      signal: expect.any(AbortSignal),
      headers: { accept: 'application/json' },
    });
  });

  it('never sends discovery traffic to a remote host or user-supplied path', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    for (const endpoint of [
      'https://remote.example/v1',
      'http://localhost:11434/something',
      'http://localhost:11434/v1?token=sample',
    ]) {
      await expect(discoverOllamaModels(endpoint)).resolves.toMatchObject({
        status: 'unavailable',
      });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('distinguishes no installed models from failure without exposing server content', async () => {
    const endpoint = 'http://localhost:11434/v1';
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ models: [] }))
      .mockResolvedValueOnce(new Response('fixture-sensitive-body', { status: 503 }))
      .mockResolvedValueOnce(new Response('x'.repeat(256 * 1024 + 1)))
      .mockRejectedValueOnce(new TypeError('fixture-sensitive-error'));
    vi.stubGlobal('fetch', fetch);
    await expect(discoverOllamaModels(endpoint)).resolves.toEqual({ status: 'ready', models: [] });
    for (const reason of ['HTTP 503', 'size limit', 'Start Ollama']) {
      await expect(discoverOllamaModels(endpoint)).resolves.toEqual({
        status: 'unavailable',
        reason: expect.stringContaining(reason),
      });
    }
  });
});
