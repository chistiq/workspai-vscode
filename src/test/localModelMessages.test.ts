import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LOCAL_MODELS_VERSION } from '../contracts/localModels.js';

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  discovery: vi.fn(),
  change: vi.fn(),
  tools: vi.fn(),
  settings: vi.fn(),
}));
vi.mock('vscode', () => ({
  window: { showWarningMessage: mocks.confirm },
  CancellationTokenSource: class {
    token = { isCancellationRequested: false };
    cancel() {
      this.token.isCancellationRequested = true;
    }
    dispose() {}
  },
}));
vi.mock('../core/aiProviderService.js', () => ({
  askConfiguredAIProviderForToolAction: mocks.tools,
}));
vi.mock('../core/ollamaModelDiscovery.js', () => ({ discoverOllamaModels: mocks.discovery }));
vi.mock('../core/ollamaModelOperations.js', () => ({
  ollamaLocalEndpoint: vi.fn(() => new URL('http://127.0.0.1:11434/api/tags')),
  changeOllamaModel: mocks.change,
}));
vi.mock('../core/workspaiSettingsBridge.js', () => ({ readWorkspaiSettings: mocks.settings }));

import { handleLocalModelMessage } from '../ui/panels/localModelMessages.js';

const baseUrl = 'http://127.0.0.1:11434/v1';
const request = {
  schemaVersion: LOCAL_MODELS_VERSION,
  requestId: '01234567-aaaa-bbbb-cccc-012345678901',
  model: 'qwen3.5:4b-q4_K_M',
  operation: 'pull',
  baseUrl,
};

const makeHost = () => ({
  context: {} as never,
  postWebviewMessage: vi.fn(),
  sendWorkspaiSettings: vi.fn(),
});

describe('Local model host boundary', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.settings.mockReturnValue({
      aiProvider: 'ollama',
      customAIBaseUrl: baseUrl,
      customAIModel: 'selected:1b',
    });
    mocks.discovery.mockResolvedValue({ status: 'ready', models: [] });
  });

  it('requires explicit approval and an observed inventory change for a download', async () => {
    const host = makeHost();
    await handleLocalModelMessage(host, 'runLocalModelOperation', request);
    expect(mocks.change).not.toHaveBeenCalled();
    expect(host.postWebviewMessage).toHaveBeenLastCalledWith(
      'localModelOperation',
      expect.objectContaining({ status: 'cancelled' })
    );

    mocks.confirm.mockResolvedValue('Download model');
    mocks.discovery.mockResolvedValueOnce({ status: 'ready', models: [] });
    mocks.discovery.mockResolvedValueOnce({ status: 'ready', models: [request.model] });
    await handleLocalModelMessage(host, 'runLocalModelOperation', request);
    expect(mocks.change).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ model: request.model, baseUrl })
    );
    expect(host.postWebviewMessage).toHaveBeenLastCalledWith(
      'localModelOperation',
      expect.objectContaining({ status: 'succeeded' })
    );
  });

  it('rejects a stale endpoint and refuses to remove the active model', async () => {
    const host = makeHost();
    await handleLocalModelMessage(host, 'runLocalModelOperation', {
      ...request,
      baseUrl: 'http://localhost:5555/v1',
    });
    expect(mocks.discovery).not.toHaveBeenCalled();

    mocks.settings.mockReturnValue({
      aiProvider: 'ollama',
      customAIBaseUrl: baseUrl,
      customAIModel: 'registry.ollama.ai/library/Selected',
    });
    mocks.discovery.mockResolvedValue({ status: 'ready', models: ['selected:latest'] });
    await handleLocalModelMessage(host, 'runLocalModelOperation', {
      ...request,
      operation: 'remove',
      model: 'selected:latest',
    });
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.change).not.toHaveBeenCalled();
    expect(host.postWebviewMessage).toHaveBeenLastCalledWith(
      'localModelOperation',
      expect.objectContaining({ status: 'failed' })
    );
  });

  it('probes only an installed model and identifies the observed tool transport', async () => {
    const host = makeHost();
    const probe = { ...request, operation: 'probe' };
    await handleLocalModelMessage(host, 'runLocalModelOperation', probe);
    expect(mocks.tools).not.toHaveBeenCalled();

    mocks.discovery.mockResolvedValue({ status: 'ready', models: [request.model] });
    mocks.tools.mockResolvedValue({
      type: 'tool',
      toolName: 'local_model_check',
      input: { value: 'ready' },
      toolTransport: 'json',
    });
    await handleLocalModelMessage(host, 'runLocalModelOperation', probe);
    expect(mocks.tools).toHaveBeenCalledExactlyOnceWith(
      host.context,
      [{ role: 'user', content: expect.stringContaining('local_model_check') }],
      [expect.objectContaining({ name: 'local_model_check' })],
      expect.any(Object),
      undefined,
      [],
      undefined,
      undefined,
      expect.objectContaining({ customAIModel: request.model })
    );
    expect(host.postWebviewMessage).toHaveBeenLastCalledWith(
      'localModelOperation',
      expect.objectContaining({ status: 'succeeded', message: expect.stringContaining('fallback') })
    );
  });
});
