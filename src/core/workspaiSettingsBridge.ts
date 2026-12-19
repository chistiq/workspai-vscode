import * as vscode from 'vscode';

import { getCurrentExtensionId } from '../utils/constants';
import { resetModelSelectionCache } from './aiModelSelection';
import {
  getAIProviderDefinition,
  isAIProviderKind,
  normalizeAIProviderKind,
  type AIProviderKind,
} from './aiProviderCatalog';
import {
  AIProviderConfigurationError,
  cloudflareWorkersAIBaseUrl,
  validateAIProviderBaseUrl,
} from './aiProviderConfiguration';

export type WorkspaiThemeMode = 'auto' | 'light' | 'dark';

export interface WorkspaiAIProviderProfile {
  baseUrl?: string;
  model?: string;
  accountId?: string;
}

export interface WorkspaiSettingsSnapshot {
  preferredModel: string;
  aiStreamTimeoutMs: number;
  aiProvider: AIProviderKind;
  customAIBaseUrl: string;
  customAIModel: string;
  cloudflareAccountId?: string;
  themeMode: WorkspaiThemeMode;
}

function normalizeThemeMode(value: unknown): WorkspaiThemeMode {
  if (value === 'light' || value === 'dark') {
    return value;
  }
  return 'auto';
}

function normalizeProviderProfiles(value: unknown): Record<string, WorkspaiAIProviderProfile> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).flatMap(([id, profile]) => {
      if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
        return [];
      }
      const candidate = profile as Record<string, unknown>;
      const baseUrl = typeof candidate.baseUrl === 'string' ? candidate.baseUrl.trim() : '';
      const model = typeof candidate.model === 'string' ? candidate.model.trim() : '';
      const accountId =
        id === 'cloudflare' && typeof candidate.accountId === 'string'
          ? candidate.accountId.trim()
          : undefined;
      return [[id, { baseUrl, model, ...(accountId && { accountId }) }]];
    })
  );
}

// Provider credentials and the user's choice of where to send requests belong
// to the same authority, including when opening a previously trusted repository.
function readUserAISetting<T>(config: vscode.WorkspaceConfiguration, key: string, fallback: T): T {
  const inspected = config.inspect?.<T>(key);
  if (inspected?.workspaceValue !== undefined || inspected?.workspaceFolderValue !== undefined) {
    return inspected.globalValue ?? inspected.defaultValue ?? fallback;
  }
  return config.get(key, fallback);
}

export function readWorkspaiSettings(): WorkspaiSettingsSnapshot {
  const config = vscode.workspace.getConfiguration('workspai');
  const preferredModel = readUserAISetting(config, 'preferredModel', 'auto');
  const aiStreamTimeoutMs = config.get<number>('aiStreamTimeoutMs', 45_000);
  const aiProvider = normalizeAIProviderKind(readUserAISetting(config, 'aiProvider', 'vscode-lm'));
  const legacyBaseUrl = readUserAISetting(config, 'customAIBaseUrl', '');
  const legacyModel = readUserAISetting(config, 'customAIModel', '');
  const profiles = normalizeProviderProfiles(readUserAISetting(config, 'aiProviderProfiles', {}));
  const provider = getAIProviderDefinition(aiProvider);
  const profile = profiles[aiProvider];
  const themeMode = config.get<string>('themeMode', 'auto');

  return {
    preferredModel:
      typeof preferredModel === 'string' && preferredModel.trim().length > 0
        ? preferredModel.trim()
        : 'auto',
    aiStreamTimeoutMs:
      typeof aiStreamTimeoutMs === 'number' && Number.isFinite(aiStreamTimeoutMs)
        ? aiStreamTimeoutMs
        : 45_000,
    aiProvider,
    customAIBaseUrl: provider.requiresAccountId
      ? cloudflareWorkersAIBaseUrl(profile?.accountId ?? '')
      : (provider.configurableBaseUrl ? profile?.baseUrl : provider.defaultBaseUrl) ||
        (aiProvider === 'openai-compatible' && typeof legacyBaseUrl === 'string'
          ? legacyBaseUrl.trim()
          : '') ||
        provider.defaultBaseUrl,
    ...(provider.requiresAccountId ? { cloudflareAccountId: profile?.accountId ?? '' } : {}),
    customAIModel:
      profile?.model ||
      (aiProvider === 'openai-compatible' && typeof legacyModel === 'string'
        ? legacyModel.trim()
        : '') ||
      provider.defaultModel,
    themeMode: normalizeThemeMode(themeMode),
  };
}

function configurationTarget(
  config: vscode.WorkspaceConfiguration,
  key: string
): vscode.ConfigurationTarget {
  const inspected = config.inspect?.(key);
  if (inspected?.workspaceFolderValue !== undefined) {
    return vscode.ConfigurationTarget.WorkspaceFolder;
  }
  if (inspected?.workspaceValue !== undefined) {
    return vscode.ConfigurationTarget.Workspace;
  }
  return vscode.ConfigurationTarget.Global;
}

export async function setWorkspaiThemeMode(mode: string): Promise<WorkspaiThemeMode> {
  const normalized = normalizeThemeMode(mode);
  await vscode.workspace
    .getConfiguration('workspai')
    .update(
      'themeMode',
      normalized,
      configurationTarget(vscode.workspace.getConfiguration('workspai'), 'themeMode')
    );
  return normalized;
}

export async function setWorkspaiPreferredModel(modelId: string): Promise<string> {
  const normalized =
    typeof modelId === 'string' && modelId.trim().length > 0 ? modelId.trim() : 'auto';
  await vscode.workspace
    .getConfiguration('workspai')
    .update('preferredModel', normalized, vscode.ConfigurationTarget.Global);
  resetModelSelectionCache();
  return normalized;
}

export async function setWorkspaiAIProvider(
  provider: string,
  options?: { preferStarterModel: boolean }
): Promise<WorkspaiSettingsSnapshot> {
  if (!isAIProviderKind(provider)) {
    throw new AIProviderConfigurationError('Unknown AI provider.');
  }
  const config = vscode.workspace.getConfiguration('workspai');
  const definition = getAIProviderDefinition(provider);
  if (
    options?.preferStarterModel &&
    definition.starterModel &&
    definition.starterModel !== definition.defaultModel &&
    !normalizeProviderProfiles(readUserAISetting(config, 'aiProviderProfiles', {}))[provider]?.model
  ) {
    await setWorkspaiCustomAIConfig({ provider, model: definition.starterModel });
  }
  await config.update('aiProvider', provider, vscode.ConfigurationTarget.Global);
  resetModelSelectionCache();
  return readWorkspaiSettings();
}

export async function setWorkspaiCustomAIConfig(input: {
  provider?: string;
  baseUrl?: string;
  model?: string;
  accountId?: string;
}): Promise<WorkspaiSettingsSnapshot> {
  const config = vscode.workspace.getConfiguration('workspai');
  if (input.provider !== undefined && !isAIProviderKind(input.provider)) {
    throw new AIProviderConfigurationError('Unknown AI provider.');
  }
  const provider =
    input.provider ?? normalizeAIProviderKind(readUserAISetting(config, 'aiProvider', 'vscode-lm'));
  if (provider === 'vscode-lm') {
    return readWorkspaiSettings();
  }
  const profiles = normalizeProviderProfiles(readUserAISetting(config, 'aiProviderProfiles', {}));
  const previous = profiles[provider] ?? {};
  const definition = getAIProviderDefinition(provider);
  const accountId = definition.requiresAccountId
    ? (input.accountId?.trim() ?? previous.accountId ?? '')
    : undefined;
  const baseUrl = definition.requiresAccountId
    ? cloudflareWorkersAIBaseUrl(accountId ?? '')
    : definition.configurableBaseUrl
      ? (input.baseUrl?.trim() ?? (previous.baseUrl || definition.defaultBaseUrl))
      : definition.defaultBaseUrl;
  if (definition.requiresAccountId && !baseUrl) {
    throw new AIProviderConfigurationError('Enter the 32-character Cloudflare Account ID.');
  }
  const model = input.model?.trim() ?? (previous.model || definition.defaultModel);
  const error = validateAIProviderBaseUrl(baseUrl);
  if (error) {
    throw new AIProviderConfigurationError(error);
  }
  if (!model) {
    throw new AIProviderConfigurationError('Model is missing.');
  }
  profiles[provider] = accountId ? { accountId, model } : { baseUrl, model };
  await config.update('aiProviderProfiles', profiles, vscode.ConfigurationTarget.Global);
  if (provider === 'openai-compatible') {
    if (typeof input.baseUrl === 'string') {
      await config.update(
        'customAIBaseUrl',
        input.baseUrl.trim(),
        vscode.ConfigurationTarget.Global
      );
    }
    if (typeof input.model === 'string') {
      await config.update('customAIModel', input.model.trim(), vscode.ConfigurationTarget.Global);
    }
  }
  return readWorkspaiSettings();
}

export async function openWorkspaiExtensionSettings(): Promise<void> {
  const extensionId = getCurrentExtensionId();
  const settingsQuery = `@ext:${extensionId} workspai`;
  await vscode.commands.executeCommand('workbench.action.openSettings', settingsQuery);
}
