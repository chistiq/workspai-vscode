import { createHash, randomBytes } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';

const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
const EXCHANGE_TIMEOUT_MS = 12_000;
const AUTHORIZATION_URL = 'https://openrouter.ai/auth';
const EXCHANGE_URL = 'https://openrouter.ai/api/v1/auth/keys';

export const OPENROUTER_RETURN_PATH = '/ai-models/openrouter';

export type OpenRouterBrowserSignInStatus =
  | { status: 'pending' }
  | { status: 'connected' }
  | { status: 'cancelled' | 'failed'; message: string };

type SignInResult = Exclude<OpenRouterBrowserSignInStatus, { status: 'pending' }>;

function sendText(response: ServerResponse, status: number, message: string) {
  response.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(message);
}

function sendReturnToEditor(response: ServerResponse, editorUri: string) {
  const nonce = randomBytes(18).toString('base64url');
  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`,
  });
  response.end(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Workspai connected</title>
<h1>OpenRouter is connected</h1><p><a id="editor" href="${editorUri}">Return to Workspai in VS Code</a></p>
<script nonce="${nonce}">history.replaceState(null, '', location.pathname); document.getElementById('editor').click();</script></html>`);
}

async function exchangeCode(code: string, verifier: string, signal: AbortSignal): Promise<string> {
  const response = await fetch(EXCHANGE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(EXCHANGE_TIMEOUT_MS)]),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('OpenRouter did not accept the authorization code.');
  }
  const payload = (await response.json()) as { key?: unknown } | null;
  if (typeof payload?.key !== 'string' || !/^[a-z0-9._~-]{12,512}$/i.test(payload.key)) {
    throw new Error('OpenRouter did not return an API key.');
  }
  return payload.key;
}

export function connectOpenRouterInBrowser(input: {
  signal: AbortSignal;
  editorUri: string;
  externalCallback: (loopback: URL) => Promise<string>;
  openBrowser: (url: string) => Promise<boolean>;
  acceptKey: (key: string) => Promise<boolean>;
}): Promise<SignInResult> {
  // The return page has no user-controlled HTML and carries no OAuth credentials.
  if (
    !/^[a-z][a-z0-9+.-]*:\/\/[a-z0-9.-]+\/ai-models\/openrouter$/i.test(input.editorUri) ||
    /^https?:/i.test(input.editorUri)
  ) {
    return Promise.resolve({
      status: 'failed',
      message: 'A VS Code return link could not be created.',
    });
  }

  const verifier = randomBytes(32).toString('base64url');
  const state = randomBytes(32).toString('base64url');
  const callbackPath = `/workspai/openrouter/${randomBytes(18).toString('base64url')}`;
  const lifetime = new AbortController();
  let acceptingCallback = true;

  return new Promise<SignInResult>((resolve) => {
    let finished = false;
    let committing = false;
    const finish = (result: SignInResult) => {
      if (finished) {
        return;
      }
      finished = true;
      clearTimeout(deadline);
      input.signal.removeEventListener('abort', cancel);
      lifetime.abort();
      resolve(result);
    };
    const cancelled = { status: 'cancelled', message: 'Browser sign-in was cancelled.' } as const;
    const cancel = () => {
      if (!committing) {
        finish(cancelled);
      }
    };
    const deadline = setTimeout(
      () =>
        finish({
          status: 'failed',
          message: 'Browser sign-in expired. Start a new connection to try again.',
        }),
      SIGN_IN_TIMEOUT_MS
    );

    const server = createServer(
      { headersTimeout: 10_000, requestTimeout: 10_000, keepAliveTimeout: 1_000 },
      (request, response) => {
        void (async () => {
          const target = request.url ?? '';
          if (request.method !== 'GET' || target.split('?', 1)[0] !== callbackPath) {
            sendText(response, 404, 'This is not a Workspai sign-in callback.');
            return;
          }
          const callback = new URL(target, 'http://127.0.0.1');
          if (!acceptingCallback || finished) {
            sendText(response, 409, 'This sign-in callback has already been used.');
            return;
          }
          const codes = callback.searchParams.getAll('code');
          const states = callback.searchParams.getAll('state');
          if (
            !codes.length &&
            (states.length === 0 || (states.length === 1 && states[0] === state)) &&
            callback.searchParams.getAll('error').length === 1 &&
            callback.searchParams.get('error') === 'access_denied'
          ) {
            sendText(response, 200, 'OpenRouter access was declined. You can return to Workspai.');
            cancel();
            return;
          }
          if (
            states.length !== 1 ||
            states[0] !== state ||
            codes.length !== 1 ||
            !/^[a-z0-9._~-]{1,2048}$/i.test(codes[0])
          ) {
            sendText(response, 400, 'This callback does not match the pending Workspai sign-in.');
            return;
          }
          acceptingCallback = false;

          let key: string;
          try {
            key = await exchangeCode(codes[0], verifier, lifetime.signal);
          } catch {
            sendText(
              response,
              502,
              'OpenRouter could not complete sign-in. Return to Workspai to retry.'
            );
            finish({
              status: 'failed',
              message: 'OpenRouter could not complete sign-in. Try again or enter an API key.',
            });
            return;
          }
          if (finished) {
            sendText(response, 409, 'This sign-in is no longer active. Return to Workspai.');
            return;
          }
          // Once storage starts, report its result. A timer or window disposal
          // cannot turn a successfully saved credential into a cancelled flow.
          committing = true;
          clearTimeout(deadline);
          if (!(await input.acceptKey(key))) {
            sendText(response, 409, 'This sign-in is no longer active. Return to Workspai.');
            finish(cancelled);
            return;
          }
          try {
            sendReturnToEditor(response, input.editorUri);
          } finally {
            finish({ status: 'connected' });
          }
        })().catch(() => {
          if (finished) {
            return;
          }
          sendText(
            response,
            500,
            'Workspai could not save the connection. Return to VS Code to retry.'
          );
          finish({
            status: 'failed',
            message: 'Could not save your OpenRouter connection in VS Code.',
          });
        });
      }
    );
    server.on('error', () =>
      finish({
        status: 'failed',
        message: 'Could not start the browser sign-in callback in VS Code.',
      })
    );
    input.signal.addEventListener('abort', cancel, { once: true });
    if (input.signal.aborted) {
      cancel();
      return;
    }
    server.listen({ host: '127.0.0.1', port: 0, signal: lifetime.signal }, () => {
      void (async () => {
        const address = server.address();
        if (finished || !address || typeof address === 'string') {
          return;
        }
        const callbackUrl = new URL(
          await input.externalCallback(new URL(callbackPath, `http://127.0.0.1:${address.port}`))
        );
        if (finished) {
          return;
        }
        if (
          callbackUrl.username ||
          callbackUrl.password ||
          callbackUrl.hash ||
          (callbackUrl.protocol !== 'https:' &&
            !(
              callbackUrl.protocol === 'http:' &&
              ['localhost', '127.0.0.1'].includes(callbackUrl.hostname)
            ))
        ) {
          finish({
            status: 'failed',
            message:
              'This VS Code host could not expose a supported sign-in callback. Use an OpenRouter API key.',
          });
          return;
        }
        const browserUrl = new URL(AUTHORIZATION_URL);
        browserUrl.search = new URLSearchParams({
          callback_url: callbackUrl.href,
          code_challenge: createHash('sha256').update(verifier).digest('base64url'),
          code_challenge_method: 'S256',
          key_label: 'Workspai for VS Code',
          state,
        }).toString();
        if (!(await input.openBrowser(browserUrl.href))) {
          finish({
            status: 'failed',
            message: 'VS Code could not open your browser. Try again or enter an API key.',
          });
        }
      })().catch(() =>
        finish({
          status: 'failed',
          message:
            'Could not open browser sign-in on this VS Code host. Use an OpenRouter API key.',
        })
      );
    });
  });
}
