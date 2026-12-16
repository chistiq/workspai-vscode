import * as vscode from 'vscode';
import { handleLocalModelMessage, LOCAL_MODEL_COMMANDS } from './localModelMessages.js';

import {
  clearCustomAIAPIKey,
  getAIProviderStatus,
  hasSavedAIProviderAPIKey,
  runConfiguredAIProviderHealthCheck,
  setCustomAIAPIKey,
} from '../../core/aiProviderService';
import {
  getAIProviderDefinition,
  isAIProviderKind,
  listAIProviderDefinitions,
} from '../../core/aiProviderCatalog';
import { AIProviderConfigurationError } from '../../core/aiProviderConfiguration';
import { discoverOllamaModels } from '../../core/ollamaModelDiscovery';
import {
  connectOpenRouterInBrowser,
  OPENROUTER_RETURN_PATH,
  type OpenRouterBrowserSignInStatus,
} from '../../core/openRouterBrowserSignIn.js';
import {
  openWorkspaiExtensionSettings,
  readWorkspaiSettings,
  setWorkspaiAIProvider,
  setWorkspaiCustomAIConfig,
  setWorkspaiPreferredModel,
  setWorkspaiThemeMode,
} from '../../core/workspaiSettingsBridge';

export type WorkspaiSettingsMessageHost = {
  context: vscode.ExtensionContext;
  postWebviewMessage: (command: string, data?: unknown) => void;
  sendWorkspaiSettings: (preferredModelOverride?: string) => Promise<void>;
};

const WORKSPAI_SETTINGS_COMMANDS = new Set([
  ...LOCAL_MODEL_COMMANDS,
  'requestWorkspaiSettings',
  'setPreferredModel',
  'setThemeMode',
  'setAIProvider',
  'setCustomAIConfig',
  'setCustomAIAPIKey',
  'clearCustomAIAPIKey',
  'testAIProvider',
  'discoverOllamaModels',
  'openAIProviderLink',
  'connectOpenRouterInBrowser',
  'cancelOpenRouterBrowserSignIn',
  'openWorkspaiExtensionSettings',
  'aiGetModels',
]);

export function isWorkspaiSettingsWebviewCommand(command: string): boolean {
  return WORKSPAI_SETTINGS_COMMANDS.has(command);
}

async function openAIProviderLink(url: string): Promise<boolean> {
  try {
    return await vscode.env.openExternal(vscode.Uri.parse(url));
  } catch {
    return false;
  }
}

async function dispatchWorkspaiSettingsWebviewMessage(
  host: WorkspaiSettingsMessageHost,
  command: string,
  data?: Record<string, unknown>
): Promise<boolean> {
  if (!isWorkspaiSettingsWebviewCommand(command)) {
    return false;
  }

  if (command === 'runLocalModelOperation' || command === 'cancelLocalModelOperation') {
    return handleLocalModelMessage(host, command, data);
  }

  switch (command) {
    case 'requestWorkspaiSettings':
      await host.sendWorkspaiSettings();
      return true;
    case 'setPreferredModel': {
      const modelId = typeof data?.modelId === 'string' ? data.modelId : 'auto';
      const preferredModel = await setWorkspaiPreferredModel(modelId);
      await host.sendWorkspaiSettings(preferredModel);
      return true;
    }
    case 'setThemeMode': {
      const mode = typeof data?.mode === 'string' ? data.mode : 'auto';
      await setWorkspaiThemeMode(mode);
      await host.sendWorkspaiSettings();
      return true;
    }
    case 'setAIProvider': {
      const provider = data?.provider;
      if (!isAIProviderKind(provider)) {
        throw new AIProviderConfigurationError('Unknown AI provider.');
      }
      const definition = getAIProviderDefinition(provider);
      const switching = readWorkspaiSettings().aiProvider !== provider;
      const needsKey =
        switching &&
        definition.requiresApiKey &&
        !(await hasSavedAIProviderAPIKey(host.context, provider));
      const settings = await setWorkspaiAIProvider(provider, { preferStarterModel: needsKey });
      if (switching) {
        stopOpenRouterBrowserSignIn(host.context);
      }
      if (provider === 'openrouter' && needsKey) {
        startOpenRouterBrowserSignIn(host);
      }
      await host.sendWorkspaiSettings();
      const needsAccount = switching && definition.requiresAccountId && !settings.customAIBaseUrl;
      if (
        provider !== 'openrouter' &&
        (needsKey || needsAccount) &&
        definition.apiKeyUrl &&
        !(await openAIProviderLink(definition.apiKeyUrl))
      ) {
        host.postWebviewMessage('aiProviderBrowserUnavailable', { provider });
      }
      return true;
    }
    case 'setCustomAIConfig': {
      await setWorkspaiCustomAIConfig({
        ...(typeof data?.provider === 'string' ? { provider: data.provider } : {}),
        baseUrl: typeof data?.baseUrl === 'string' ? data.baseUrl : undefined,
        model: typeof data?.model === 'string' ? data.model : undefined,
        accountId: typeof data?.accountId === 'string' ? data.accountId : undefined,
      });
      await host.sendWorkspaiSettings();
      return true;
    }
    case 'setCustomAIAPIKey': {
      const apiKey = typeof data?.apiKey === 'string' ? data.apiKey : '';
      if (!apiKey.trim()) {
        throw new AIProviderConfigurationError('Enter an API key to save.');
      }
      if ((data?.provider ?? readWorkspaiSettings().aiProvider) === 'openrouter') {
        stopOpenRouterBrowserSignIn(host.context);
      }
      await setCustomAIAPIKey(
        host.context,
        apiKey,
        typeof data?.provider === 'string' ? data.provider : undefined
      );
      await host.sendWorkspaiSettings();
      return true;
    }
    case 'clearCustomAIAPIKey':
      if ((data?.provider ?? readWorkspaiSettings().aiProvider) === 'openrouter') {
        stopOpenRouterBrowserSignIn(host.context);
      }
      await clearCustomAIAPIKey(
        host.context,
        typeof data?.provider === 'string' ? data.provider : undefined
      );
      await host.sendWorkspaiSettings();
      return true;
    case 'connectOpenRouterInBrowser':
      if (readWorkspaiSettings().aiProvider !== 'openrouter') {
        throw new AIProviderConfigurationError(
          'Select OpenRouter before starting browser sign-in.'
        );
      }
      if (!(await hasSavedAIProviderAPIKey(host.context, 'openrouter'))) {
        await setWorkspaiAIProvider('openrouter', { preferStarterModel: true });
      }
      startOpenRouterBrowserSignIn(host);
      await host.sendWorkspaiSettings();
      return true;
    case 'cancelOpenRouterBrowserSignIn':
      openRouterBrowserSignIns.get(host.context)?.controller.abort();
      return true;
    case 'testAIProvider': {
      const settings = await enqueueProviderSettings(host.context, async () => {
        const snapshot = readWorkspaiSettings();
        if (data?.provider && data.provider !== snapshot.aiProvider) {
          throw new AIProviderConfigurationError(
            'Provider selection changed. Refresh settings before testing.'
          );
        }
        if (
          (typeof data?.baseUrl === 'string' && data.baseUrl !== snapshot.customAIBaseUrl) ||
          (typeof data?.model === 'string' && data.model !== snapshot.customAIModel) ||
          (typeof data?.preferredModel === 'string' &&
            data.preferredModel !== snapshot.preferredModel)
        ) {
          throw new AIProviderConfigurationError(
            'Provider configuration changed. Refresh settings before testing.'
          );
        }
        return snapshot;
      });
      const result = await runConfiguredAIProviderHealthCheck(host.context, undefined, settings);
      host.postWebviewMessage('aiProviderHealthCheck', { ...result, requestId: data?.requestId });
      await host.sendWorkspaiSettings();
      return true;
    }
    case 'discoverOllamaModels': {
      const settings = readWorkspaiSettings();
      const result =
        settings.aiProvider === 'ollama' && settings.customAIBaseUrl === data?.baseUrl
          ? await discoverOllamaModels(settings.customAIBaseUrl)
          : {
              status: 'unavailable',
              reason: 'The Ollama endpoint changed. Refresh settings and try again.',
            };
      host.postWebviewMessage('ollamaModelsDiscovered', { ...result, requestId: data?.requestId });
      return true;
    }
    case 'openAIProviderLink': {
      if (!isAIProviderKind(data?.provider)) {
        return true;
      }
      const provider = getAIProviderDefinition(data?.provider);
      const url =
        data?.destination === 'api-key'
          ? provider.apiKeyUrl
          : data?.destination === 'install'
            ? provider.installUrl
            : provider.docsUrl;
      if (url && !(await openAIProviderLink(url))) {
        host.postWebviewMessage('aiProviderBrowserUnavailable', { provider: provider.id });
      }
      return true;
    }
    case 'openWorkspaiExtensionSettings':
      await openWorkspaiExtensionSettings();
      return true;
    case 'aiGetModels': {
      try {
        const { listAvailableModels } = await import('../../core/aiService.js');
        const models = await listAvailableModels();
        host.postWebviewMessage('aiModelsList', { models });
      } catch {
        host.postWebviewMessage('aiModelsList', { models: [] });
      }
      return true;
    }
    default:
      return false;
  }
}

const providerResultCommands = new Set([
  'setPreferredModel',
  'setAIProvider',
  'setCustomAIConfig',
  'setCustomAIAPIKey',
  'clearCustomAIAPIKey',
  'testAIProvider',
  'connectOpenRouterInBrowser',
  'cancelOpenRouterBrowserSignIn',
]);
const settingsLanes = new WeakMap<vscode.ExtensionContext, Promise<unknown>>();

type OpenRouterSignIn = {
  controller: AbortController;
  state: OpenRouterBrowserSignInStatus;
};
const openRouterBrowserSignIns = new WeakMap<vscode.ExtensionContext, OpenRouterSignIn>();

export function stopOpenRouterBrowserSignIn(context: vscode.ExtensionContext) {
  const attempt = openRouterBrowserSignIns.get(context);
  openRouterBrowserSignIns.delete(context);
  attempt?.controller.abort();
}

export function canReturnToOpenRouterSettings(context: vscode.ExtensionContext, uri: vscode.Uri) {
  return (
    uri.path === OPENROUTER_RETURN_PATH &&
    !uri.query &&
    !uri.fragment &&
    openRouterBrowserSignIns.get(context)?.state.status === 'connected'
  );
}

function enqueueProviderSettings<T>(context: vscode.ExtensionContext, operation: () => Promise<T>) {
  const previous = settingsLanes.get(context) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(operation);
  settingsLanes.set(context, next);
  return next.finally(() => {
    if (settingsLanes.get(context) === next) {
      settingsLanes.delete(context);
    }
  });
}

function startOpenRouterBrowserSignIn(host: WorkspaiSettingsMessageHost) {
  const { context } = host;
  if (openRouterBrowserSignIns.get(context)?.state.status === 'pending') {
    return;
  }
  const attempt: OpenRouterSignIn = {
    controller: new AbortController(),
    state: { status: 'pending' },
  };
  openRouterBrowserSignIns.set(context, attempt);
  const returnUri = vscode.Uri.from({
    scheme: vscode.env.uriScheme,
    authority: context.extension.id,
    path: OPENROUTER_RETURN_PATH,
  });
  void connectOpenRouterInBrowser({
    signal: attempt.controller.signal,
    editorUri: returnUri.toString(),
    externalCallback: async (url) =>
      (await vscode.env.asExternalUri(vscode.Uri.parse(url.href))).toString(),
    openBrowser: openAIProviderLink,
    acceptKey: (key) =>
      enqueueProviderSettings(context, async () => {
        if (
          attempt.controller.signal.aborted ||
          openRouterBrowserSignIns.get(context) !== attempt ||
          readWorkspaiSettings().aiProvider !== 'openrouter'
        ) {
          return false;
        }
        await setCustomAIAPIKey(context, key, 'openrouter');
        attempt.state = { status: 'connected' };
        return true;
      }),
  })
    .then(async (state) => {
      if (openRouterBrowserSignIns.get(context) === attempt) {
        if (attempt.state.status !== 'connected') {
          attempt.state = state;
        }
        await host.sendWorkspaiSettings();
      }
    })
    .catch(() => {
      // The Settings panel may close while a browser connection is completing.
    });
}

export async function tryDispatchWorkspaiSettingsWebviewMessage(
  host: WorkspaiSettingsMessageHost,
  command: string,
  data?: Record<string, unknown>
): Promise<boolean> {
  if (!providerResultCommands.has(command)) {
    return dispatchWorkspaiSettingsWebviewMessage(host, command, data);
  }
  const run = async () => {
    let healthCheck: unknown;
    try {
      if (data?.provider !== undefined && !isAIProviderKind(data.provider)) {
        throw new AIProviderConfigurationError('Unknown AI provider.');
      }
      await dispatchWorkspaiSettingsWebviewMessage(
        {
          ...host,
          postWebviewMessage: (name, payload) => {
            if (name === 'aiProviderHealthCheck') {
              healthCheck = payload;
            }
            host.postWebviewMessage(name, payload);
          },
        },
        command,
        data
      );
      host.postWebviewMessage('aiProviderSettingsResult', {
        requestId: data?.requestId,
        provider: data?.provider,
        command,
        ok: true,
        message:
          command === 'testAIProvider'
            ? 'Provider test finished.'
            : command === 'connectOpenRouterInBrowser' ||
                command === 'cancelOpenRouterBrowserSignIn'
              ? ''
              : 'Provider settings saved.',
        ...(healthCheck ? { healthCheck } : {}),
      });
    } catch (error) {
      host.postWebviewMessage('aiProviderSettingsResult', {
        requestId: data?.requestId,
        provider: data?.provider,
        command,
        ok: false,
        message:
          error instanceof AIProviderConfigurationError
            ? error.message
            : 'Could not confirm the provider update. Refresh settings and try again.',
      });
    }
    return true;
  };
  return command === 'testAIProvider' ? run() : enqueueProviderSettings(host.context, run);
}

export async function buildWorkspaiSettingsPayload(
  context: vscode.ExtensionContext,
  preferredModelOverride?: string
) {
  const settings = readWorkspaiSettings();
  let models: Array<{ id: string; name: string; vendor: string }> = [];
  const aiProviderStatus = await getAIProviderStatus(context, settings);

  if (settings.aiProvider === 'vscode-lm') {
    try {
      const { listAvailableModels } = await import('../../core/aiService.js');
      models = await listAvailableModels();
    } catch {
      models = [];
    }
  }

  if (settings.aiProvider === 'vscode-lm' && models.length === 0) {
    aiProviderStatus.ready = false;
    aiProviderStatus.reason =
      'No available VS Code language models. Choose another provider here, or enable a VS Code model and refresh.';
  }

  return {
    preferredModel: preferredModelOverride ?? settings.preferredModel,
    aiStreamTimeoutMs: settings.aiStreamTimeoutMs,
    aiProvider: settings.aiProvider,
    customAIBaseUrl: settings.customAIBaseUrl,
    customAIModel: settings.customAIModel,
    cloudflareAccountId: settings.cloudflareAccountId,
    openRouterBrowserSignIn:
      settings.aiProvider === 'openrouter'
        ? openRouterBrowserSignIns.get(context)?.state
        : undefined,
    themeMode: settings.themeMode,
    aiProviderStatus,
    aiProviderCatalog: listAIProviderDefinitions(),
    models,
  };
}
