import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectOpenRouterInBrowser } from '../core/openRouterBrowserSignIn.js';

const requestLoopback = globalThis.fetch;

function beginSignIn(overrides: Partial<Parameters<typeof connectOpenRouterInBrowser>[0]> = {}) {
  const controller = new AbortController();
  let resolveBrowserUrl!: (url: URL) => void;
  const browserUrl = new Promise<URL>((resolve) => {
    resolveBrowserUrl = resolve;
  });
  const acceptKey = vi.fn(async (_key: string) => true);
  const result = connectOpenRouterInBrowser({
    signal: controller.signal,
    editorUri: 'vscode://rapidkit.rapidkit-vscode/ai-models/openrouter',
    externalCallback: async (url) => url.href,
    openBrowser: async (url) => {
      resolveBrowserUrl(new URL(url));
      return true;
    },
    acceptKey,
    ...overrides,
  });
  return {
    controller,
    browserUrl: () =>
      Promise.race([
        browserUrl,
        result.then((outcome) => {
          throw new Error(
            outcome.status === 'connected' ? 'Browser did not open' : outcome.message
          );
        }),
      ]),
    acceptKey,
    result,
  };
}

function callbackFor(browserUrl: URL) {
  const callback = new URL(browserUrl.searchParams.get('callback_url')!);
  callback.searchParams.set('state', browserUrl.searchParams.get('state')!);
  callback.searchParams.set('code', 'fake-auth-code-123');
  return callback;
}

describe('OpenRouter browser sign-in', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses a real ephemeral loopback callback, rejects unrelated state, and exchanges one code with PKCE', async () => {
    const apiKey = 'sk-or-v1-fixture-for-secret-storage';
    const exchange = vi.fn<typeof fetch>(async () => Response.json({ key: apiKey }));
    vi.stubGlobal('fetch', exchange);
    const signIn = beginSignIn();
    try {
      const browserUrl = await signIn.browserUrl();
      const callback = callbackFor(browserUrl);
      expect(browserUrl.origin + browserUrl.pathname).toBe('https://openrouter.ai/auth');
      expect(callback.hostname).toBe('127.0.0.1');
      expect(Number(callback.port)).toBeGreaterThan(0);
      expect(browserUrl.searchParams.get('code_challenge_method')).toBe('S256');
      const wrongState = new URL(callback);
      wrongState.searchParams.set('state', 'wrong-state');
      expect((await requestLoopback(wrongState)).status).toBe(400);
      expect(exchange).not.toHaveBeenCalled();

      const response = await requestLoopback(callback);
      expect(response.status).toBe(200);
      expect(response.headers.get('referrer-policy')).toBe('no-referrer');
      const landing = await response.text();
      expect(landing).toContain('vscode://rapidkit.rapidkit-vscode/ai-models/openrouter');
      expect(landing).not.toMatch(/fake-auth-code-123|sk-or-v1/);
      expect(landing).not.toContain(callback.searchParams.get('state'));
      await expect(signIn.result).resolves.toEqual({ status: 'connected' });
      expect(signIn.acceptKey).toHaveBeenCalledExactlyOnceWith(apiKey);

      const [exchangeUrl, init] = exchange.mock.calls[0];
      expect(exchangeUrl).toBe('https://openrouter.ai/api/v1/auth/keys');
      expect(init?.redirect).toBe('error');
      const body = JSON.parse(String(init?.body));
      expect(body.code).toBe('fake-auth-code-123');
      expect(createHash('sha256').update(body.code_verifier).digest('base64url')).toBe(
        browserUrl.searchParams.get('code_challenge')
      );
      expect(exchange).toHaveBeenCalledTimes(1);
    } finally {
      signIn.controller.abort();
      await signIn.result;
    }
  });

  it('stops cleanly when sign-in is cancelled and does not save credentials', async () => {
    const signIn = beginSignIn();
    const callback = callbackFor(await signIn.browserUrl());
    signIn.controller.abort();
    await expect(signIn.result).resolves.toMatchObject({ status: 'cancelled' });
    await expect(requestLoopback(callback)).rejects.toThrow();
    expect(signIn.acceptKey).not.toHaveBeenCalled();
  });

  it('rejects unusable forwarded callbacks before opening OpenRouter', async () => {
    const openBrowser = vi.fn();
    const signIn = beginSignIn({
      externalCallback: async () => 'http://remote.example/callback',
      openBrowser,
    });
    await expect(signIn.result).resolves.toMatchObject({
      status: 'failed',
      message: expect.stringContaining('supported sign-in callback'),
    });
    expect(openBrowser).not.toHaveBeenCalled();
    expect(signIn.acceptKey).not.toHaveBeenCalled();
  });

  it('reports the save result when cancellation arrives during the credential commit', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ key: 'fixture-openrouter-key' }))
    );
    let release!: () => void;
    const committed = new Promise<boolean>((resolve) => {
      release = () => resolve(true);
    });
    const acceptKey = vi.fn(() => committed);
    const signIn = beginSignIn({ acceptKey });
    const response = requestLoopback(callbackFor(await signIn.browserUrl()));
    try {
      await vi.waitFor(() => expect(acceptKey).toHaveBeenCalledTimes(1));
      signIn.controller.abort();
    } finally {
      release();
    }
    expect((await response).status).toBe(200);
    await expect(signIn.result).resolves.toEqual({ status: 'connected' });
  });

  it('keeps upstream details private when the code exchange is rejected', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ error: 'private-provider-diagnostic' }, { status: 403 }))
    );
    const signIn = beginSignIn();
    try {
      const response = await requestLoopback(callbackFor(await signIn.browserUrl()));
      expect(response.status).toBe(502);
      expect(await response.text()).not.toContain('private-provider-diagnostic');
      await expect(signIn.result).resolves.toMatchObject({ status: 'failed' });
      expect(signIn.acceptKey).not.toHaveBeenCalled();
    } finally {
      signIn.controller.abort();
      await signIn.result;
    }
  });
});
