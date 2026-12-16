import {
  ExternalLink,
  KeyRound,
  Loader2,
  Palette,
  RefreshCw,
  Settings2,
  Sparkles,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { normalizeExtensionWebviewMessage } from '@workspai-contracts/webviewProtocol';
import { ModelSelect } from '@/components/ModelSelect';
import { OllamaModels } from '@/components/OllamaModels';
import type { ThemeMode } from '@/components/StudioRedesign/styles/themeSystem';
import type { AIProviderDefinition } from '../../../src/core/aiProviderCatalog';
import type { OpenRouterBrowserSignInStatus } from '../../../src/core/openRouterBrowserSignIn';
import { vscode } from '@/vscode';
import type { ProviderSettingsNotice } from '@/lib/useAIProviderSettingsActions';

export interface WorkspaiSettingsModel {
  id: string;
  name: string;
  vendor: string;
}

export type WorkspaiAIProviderDefinition = AIProviderDefinition;

const PROVIDER_GROUPS = [
  {
    label: 'VS Code and local',
    matches: (provider: AIProviderDefinition) => ['vscode-lm', 'ollama'].includes(provider.id),
  },
  {
    label: 'Cloud providers with a free tier',
    matches: (provider: AIProviderDefinition) => Boolean(provider.starterModel),
  },
  {
    label: 'Other providers',
    matches: (provider: AIProviderDefinition) =>
      !provider.starterModel && !['vscode-lm', 'ollama'].includes(provider.id),
  },
];

interface WorkspaiSettingsPanelProps {
  availableModels: WorkspaiSettingsModel[];
  preferredModelId: string;
  aiProvider: string;
  aiProviderCatalog: WorkspaiAIProviderDefinition[];
  customAIBaseUrl: string;
  customAIModel: string;
  cloudflareAccountId?: string;
  openRouterBrowserSignIn?: OpenRouterBrowserSignInStatus;
  onOpenRouterConnect?: () => void;
  onOpenRouterCancel?: () => void;
  aiProviderStatus: {
    provider: string;
    ready: boolean;
    label: string;
    reason?: string;
    hasApiKey?: boolean;
  } | null;
  aiProviderHealthCheck: {
    ok: boolean;
    label: string;
    latencyMs?: number;
    model?: string;
    reason?: string;
  } | null;
  providerHealthChecking: boolean;
  providerSettingsPending?: string | null;
  providerSettingsNotice?: ProviderSettingsNotice | null;
  modelsLoading: boolean;
  onPreferredModelChange: (modelId: string) => void;
  onProviderChange: (provider: string) => void;
  onCustomAIConfigSave: (input: { baseUrl: string; model: string; accountId?: string }) => void;
  onCustomAIAPIKeySave: (apiKey: string) => void;
  onCustomAIAPIKeyClear: () => void;
  onTestAIProvider: () => void;
  onRefreshModels: () => void;
  themeMode: ThemeMode;
  onThemeModeChange: (mode: ThemeMode) => void;
}

export function WorkspaiSettingsPanel({
  availableModels,
  preferredModelId,
  aiProvider,
  aiProviderCatalog,
  customAIBaseUrl,
  customAIModel,
  cloudflareAccountId = '',
  openRouterBrowserSignIn,
  onOpenRouterConnect,
  onOpenRouterCancel,
  aiProviderStatus,
  aiProviderHealthCheck,
  providerHealthChecking,
  providerSettingsPending,
  providerSettingsNotice,
  modelsLoading,
  onPreferredModelChange,
  onProviderChange,
  onCustomAIConfigSave,
  onCustomAIAPIKeySave,
  onCustomAIAPIKeyClear,
  onTestAIProvider,
  onRefreshModels,
  themeMode,
  onThemeModeChange,
}: WorkspaiSettingsPanelProps) {
  const selectedModel = availableModels.find((model) => model.id === preferredModelId);
  const selectedProvider = useMemo(
    () => aiProviderCatalog.find((provider) => provider.id === aiProvider),
    [aiProvider, aiProviderCatalog]
  );
  const usesVSCodeModels =
    selectedProvider?.protocol === 'vscode-lm' || (!selectedProvider && aiProvider === 'vscode-lm');
  const [customBaseUrlDraft, setCustomBaseUrlDraft] = useState(customAIBaseUrl);
  const [customModelDraft, setCustomModelDraft] = useState(customAIModel);
  const [accountIdDraft, setAccountIdDraft] = useState(cloudflareAccountId);
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [browserUnavailable, setBrowserUnavailable] = useState<string>();

  const savedConfig = useRef({
    provider: aiProvider,
    baseUrl: customAIBaseUrl,
    model: customAIModel,
    accountId: cloudflareAccountId,
  });
  const busy = Boolean(providerSettingsPending) || providerHealthChecking;
  const configDirty =
    customBaseUrlDraft.trim() !== customAIBaseUrl ||
    customModelDraft.trim() !== customAIModel ||
    accountIdDraft.trim() !== cloudflareAccountId;
  const unsaved = configDirty || Boolean(apiKeyDraft.trim());

  useEffect(() => {
    const previous = savedConfig.current;
    const changedProvider = previous.provider !== aiProvider;
    setCustomBaseUrlDraft((draft) =>
      changedProvider || draft.trim() === previous.baseUrl || draft.trim() === customAIBaseUrl
        ? customAIBaseUrl
        : draft
    );
    setCustomModelDraft((draft) =>
      changedProvider || draft.trim() === previous.model || draft.trim() === customAIModel
        ? customAIModel
        : draft
    );
    setAccountIdDraft((draft) =>
      changedProvider || draft.trim() === previous.accountId ? cloudflareAccountId : draft
    );
    if (changedProvider) {
      setApiKeyDraft('');
    }
    savedConfig.current = {
      provider: aiProvider,
      baseUrl: customAIBaseUrl,
      model: customAIModel,
      accountId: cloudflareAccountId,
    };
  }, [aiProvider, customAIBaseUrl, customAIModel, cloudflareAccountId]);

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      const message = normalizeExtensionWebviewMessage(event.data);
      if (
        message?.command === 'aiProviderBrowserUnavailable' &&
        typeof message.data?.provider === 'string'
      ) {
        setBrowserUnavailable(message.data.provider);
      }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);

  const openProviderLink = (destination: 'docs' | 'api-key' | 'install') => {
    setBrowserUnavailable(undefined);
    vscode.postMessage('openAIProviderLink', { provider: aiProvider, destination });
  };

  const saveConfig = (model: string) =>
    onCustomAIConfigSave({
      baseUrl: customBaseUrlDraft,
      model,
      ...(selectedProvider?.requiresAccountId ? { accountId: accountIdDraft } : {}),
    });
  const suggestedModels = aiProvider === 'ollama' ? [] : (selectedProvider?.modelSuggestions ?? []);

  useEffect(() => {
    if (
      providerSettingsNotice?.ok &&
      providerSettingsNotice.provider === aiProvider &&
      providerSettingsNotice.command === 'setCustomAIAPIKey'
    ) {
      setApiKeyDraft('');
    }
  }, [providerSettingsNotice, aiProvider]);

  const testProviderRow = (
    <div className="ws-settings-row">
      <button
        type="button"
        className="ws-btn"
        onClick={onTestAIProvider}
        disabled={busy || unsaved || !aiProviderStatus?.ready}
      >
        {providerHealthChecking ? (
          <Loader2 size={13} className="workspai-spinner" />
        ) : (
          <RefreshCw size={13} />
        )}
        Test provider
      </button>
      <span className="ws-settings-meta">
        {unsaved
          ? 'Save your config and API key before testing.'
          : aiProviderHealthCheck
            ? aiProviderHealthCheck.ok
              ? `Healthy${aiProviderHealthCheck.latencyMs ? ` · ${aiProviderHealthCheck.latencyMs}ms` : ''}`
              : aiProviderHealthCheck.reason || 'Health check failed'
            : 'Tests the saved configuration with a minimal live request.'}
      </span>
    </div>
  );

  return (
    <section className="ws-settings-shell" aria-label="Workspai settings">
      <div className="ws-settings-header">
        <div>
          <div className="ws-kicker">Configuration</div>
          <h2 className="ws-settings-title">Workspai Settings</h2>
          <p className="ws-settings-subtitle">
            Choose your AI provider, connection, model, and appearance.
          </p>
        </div>
        <button
          type="button"
          className="ws-btn ws-btn--ghost"
          onClick={() => vscode.postMessage('openWorkspaiExtensionSettings')}
        >
          <ExternalLink size={13} />
          VS Code settings
        </button>
      </div>

      <div className="ws-settings-grid">
        <article className="ws-card ws-settings-card">
          <div className="ws-settings-card-head">
            <Sparkles size={15} />
            <div>
              <h3>AI &amp; Models</h3>
              <p>Choose the model source used by Create, Assistant, and governed repair flows.</p>
            </div>
          </div>

          <label className="ws-field">
            <span className="ws-field__label">Provider</span>
            <select
              value={aiProvider}
              disabled={
                (Boolean(providerSettingsPending) &&
                  providerSettingsPending !== 'testAIProvider') ||
                aiProviderCatalog.length === 0
              }
              onChange={(event) => {
                setBrowserUnavailable(undefined);
                onProviderChange(event.target.value);
              }}
            >
              {aiProviderCatalog.length === 0 ? (
                <option value={aiProvider}>Loading providers...</option>
              ) : null}
              {PROVIDER_GROUPS.map(({ label, matches }) => {
                const options = aiProviderCatalog.filter(matches);
                return (
                  options.length > 0 && (
                    <optgroup key={label} label={label}>
                      {options.map((provider) => (
                        <option key={provider.id} value={provider.id}>
                          {provider.label}
                        </option>
                      ))}
                    </optgroup>
                  )
                );
              })}
            </select>
            <small className="ws-field__hint">
              {selectedProvider?.description ?? 'Choose how Workspai reaches your model.'}
            </small>
          </label>

          <div className="ws-settings-provider-summary">
            <div>
              <span
                className={`ws-settings-provider-state ${
                  aiProviderStatus?.ready ? 'is-ready' : 'needs-setup'
                }`}
              >
                {aiProviderStatus?.ready ? 'Configured' : 'Setup required'}
              </span>
              <strong>{selectedProvider?.shortLabel ?? aiProviderStatus?.label}</strong>
            </div>
            <div className="ws-settings-provider-links">
              {selectedProvider?.docsUrl ? (
                <button
                  type="button"
                  className="ws-btn ws-btn--ghost"
                  onClick={() => openProviderLink('docs')}
                >
                  <ExternalLink size={12} />
                  Setup guide
                </button>
              ) : null}
              {selectedProvider?.apiKeyUrl ? (
                <button
                  type="button"
                  className="ws-btn ws-btn--ghost"
                  onClick={() => openProviderLink('api-key')}
                >
                  <KeyRound size={12} />
                  {selectedProvider.requiresAccountId
                    ? 'Open Workers AI'
                    : aiProvider === 'openrouter'
                      ? 'Get API key manually'
                      : 'Sign in / Get API key'}
                </button>
              ) : null}
              {selectedProvider?.installUrl ? (
                <button
                  type="button"
                  className="ws-btn ws-btn--ghost"
                  onClick={() => openProviderLink('install')}
                >
                  <ExternalLink size={12} />
                  Install Ollama
                </button>
              ) : null}
            </div>
          </div>

          {aiProvider === 'openrouter' && onOpenRouterConnect ? (
            <div className="ws-settings-row">
              {openRouterBrowserSignIn?.status === 'pending' ? (
                <>
                  <span className="ws-settings-meta" role="status">
                    Finish signing in in your browser to return to Workspai.
                  </span>
                  <button
                    type="button"
                    className="ws-btn ws-btn--ghost"
                    disabled={busy}
                    onClick={onOpenRouterCancel}
                  >
                    Cancel sign-in
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="ws-btn"
                    disabled={busy}
                    onClick={onOpenRouterConnect}
                  >
                    <ExternalLink size={13} />
                    {aiProviderStatus?.hasApiKey
                      ? 'Reconnect with OpenRouter'
                      : 'Connect with OpenRouter'}
                  </button>
                  {openRouterBrowserSignIn?.status === 'connected' ? (
                    <span className="ws-settings-meta" role="status">
                      Connected with your OpenRouter account.
                    </span>
                  ) : openRouterBrowserSignIn?.message ? (
                    <span
                      className="ws-settings-meta"
                      role={openRouterBrowserSignIn.status === 'failed' ? 'alert' : 'status'}
                    >
                      {openRouterBrowserSignIn.message}
                    </span>
                  ) : null}
                </>
              )}
            </div>
          ) : null}

          {aiProviderStatus?.reason ? (
            <p className="ws-field__hint" role="status">
              {aiProviderStatus.reason}
            </p>
          ) : null}
          {selectedProvider?.setupHint ? (
            <p className="ws-field__hint">{selectedProvider.setupHint}</p>
          ) : null}
          {browserUnavailable === aiProvider ? (
            <p className="ws-field__hint" role="alert">
              VS Code couldn’t open the browser. Try the setup link again after checking your
              browser settings.
            </p>
          ) : null}
          {providerSettingsPending ? (
            <p className="ws-field__hint" role="status">
              {providerHealthChecking ? 'Testing provider...' : 'Saving provider settings...'}
            </p>
          ) : null}
          {providerSettingsNotice?.message && providerSettingsNotice.provider === aiProvider ? (
            <p className="ws-field__hint" role={providerSettingsNotice.ok ? 'status' : 'alert'}>
              {providerSettingsNotice.message}
            </p>
          ) : null}

          {usesVSCodeModels ? (
            <>
              <label className="ws-field">
                <span className="ws-field__label">Default model</span>
                <ModelSelect
                  disabled={busy}
                  value={preferredModelId === 'auto' ? null : preferredModelId}
                  models={availableModels}
                  orphanValue={preferredModelId}
                  showVendor
                  autoLabel="Auto — available VS Code model"
                  ariaLabel="Default AI model"
                  onChange={(modelId) => onPreferredModelChange(modelId ?? 'auto')}
                />
                <small className="ws-field__hint">
                  {preferredModelId === 'auto'
                    ? 'Use provider Auto when available, otherwise an available VS Code model.'
                    : selectedModel
                      ? `Using ${selectedModel.name}${selectedModel.vendor ? ` · ${selectedModel.vendor}` : ''}.`
                      : 'Selected model is not currently entitled in this VS Code session.'}
                </small>
              </label>

              <div className="ws-settings-row">
                <button
                  type="button"
                  className="ws-btn"
                  onClick={onRefreshModels}
                  disabled={busy || modelsLoading}
                >
                  {modelsLoading ? (
                    <Loader2 size={13} className="workspai-spinner" />
                  ) : (
                    <RefreshCw size={13} />
                  )}
                  Refresh available models
                </button>
                <span className="ws-settings-meta">
                  {availableModels.length === 0
                    ? 'No VS Code models detected. Choose Ollama or a cloud provider above to continue.'
                    : `${availableModels.length} entitled model(s) in this VS Code session`}
                </span>
              </div>
              {testProviderRow}
            </>
          ) : null}
        </article>

        {usesVSCodeModels ? null : (
          <article className="ws-card ws-settings-card ws-settings-card--muted">
            <div className="ws-settings-card-head">
              <KeyRound size={15} />
              <div>
                <h3>{selectedProvider?.shortLabel ?? 'API provider'} connection</h3>
                <p>
                  Model and endpoint settings stay in VS Code. Credentials stay in Secret Storage.
                </p>
              </div>
            </div>

            {selectedProvider?.requiresAccountId ? (
              <label className="ws-field">
                <span className="ws-field__label">Cloudflare Account ID</span>
                <input
                  value={accountIdDraft}
                  onChange={(event) => setAccountIdDraft(event.target.value)}
                  disabled={busy}
                  autoComplete="off"
                  spellCheck={false}
                />
                <small className="ws-field__hint">
                  Copy your Account ID from Use REST API in the Workers AI dashboard.
                </small>
              </label>
            ) : (
              <label className="ws-field">
                <span className="ws-field__label">Base URL</span>
                <input
                  value={customBaseUrlDraft}
                  disabled={busy}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setCustomBaseUrlDraft(event.target.value)}
                  placeholder={selectedProvider?.defaultBaseUrl || 'https://api.example.com/v1'}
                  readOnly={!selectedProvider?.configurableBaseUrl}
                />
                <small className="ws-field__hint">
                  {selectedProvider?.configurableBaseUrl
                    ? 'Use HTTPS for hosted providers; HTTP is accepted only for localhost.'
                    : 'Official provider endpoint. Choose Custom API to enter another endpoint.'}
                </small>
              </label>
            )}

            <label className="ws-field">
              <span className="ws-field__label">Model</span>
              <input
                value={customModelDraft}
                disabled={busy}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setCustomModelDraft(event.target.value)}
                placeholder={selectedProvider?.defaultModel || 'provider-model-id'}
              />
              <small className="ws-field__hint">
                Enter the exact model ID exposed by {selectedProvider?.shortLabel ?? 'the provider'}
                .
              </small>
            </label>

            {suggestedModels.length ? (
              <label className="ws-field">
                <span className="ws-field__label">Suggested models</span>
                <select
                  value={suggestedModels.includes(customModelDraft) ? customModelDraft : ''}
                  disabled={busy}
                  onChange={(event) => {
                    const model = event.target.value;
                    setCustomModelDraft(model);
                    if (!configDirty && (!selectedProvider?.requiresAccountId || customAIBaseUrl)) {
                      saveConfig(model);
                    }
                  }}
                >
                  <option value="" disabled>
                    Choose a suggested model
                  </option>
                  {suggestedModels.map((model) => (
                    <option key={model} value={model}>
                      {model}
                      {model === selectedProvider?.starterModel ? ' — Free-tier preset' : ''}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            {aiProvider === 'ollama' ? (
              <OllamaModels
                baseUrl={customAIBaseUrl}
                selectedModel={customAIModel}
                blockedReason={
                  busy
                    ? 'Wait for the current provider operation to finish.'
                    : customBaseUrlDraft.trim() !== customAIBaseUrl
                      ? 'Save the Ollama base URL before managing models.'
                      : undefined
                }
                onSelect={(model) => {
                  setCustomModelDraft(model);
                  saveConfig(model);
                }}
              />
            ) : null}

            <div className="ws-settings-row">
              <button
                type="button"
                className="ws-btn"
                disabled={busy || !configDirty}
                onClick={() => saveConfig(customModelDraft)}
              >
                Save provider config
              </button>
              <span className="ws-settings-meta">
                API keys are stored in VS Code Secret Storage only.
              </span>
            </div>

            <label className="ws-field">
              <span className="ws-field__label">{selectedProvider?.apiKeyLabel ?? 'API key'}</span>
              <input
                type="password"
                disabled={busy}
                autoComplete="new-password"
                spellCheck={false}
                value={apiKeyDraft}
                onChange={(event) => setApiKeyDraft(event.target.value)}
                placeholder={
                  aiProviderStatus?.hasApiKey
                    ? 'Key saved'
                    : selectedProvider?.requiresApiKey
                      ? 'Paste key to save'
                      : 'Optional for this local provider'
                }
              />
            </label>

            <div className="ws-settings-row">
              <button
                type="button"
                className="ws-btn"
                onClick={() => {
                  onCustomAIAPIKeySave(apiKeyDraft);
                }}
                disabled={busy || !apiKeyDraft.trim()}
              >
                Save API key
              </button>
              <button
                type="button"
                className="ws-btn ws-btn--ghost"
                onClick={onCustomAIAPIKeyClear}
                disabled={busy || !aiProviderStatus?.hasApiKey}
              >
                Clear key
              </button>
            </div>

            {testProviderRow}
          </article>
        )}

        <article className="ws-card ws-settings-card">
          <div className="ws-settings-card-head">
            <Palette size={15} />
            <div>
              <h3>Appearance</h3>
              <p>Choose how Workspai webviews follow your editor color theme.</p>
            </div>
          </div>

          <label className="ws-field">
            <span className="ws-field__label">Theme mode</span>
            <select
              value={themeMode}
              onChange={(event) => onThemeModeChange(event.target.value as ThemeMode)}
            >
              <option value="auto">Auto — follow VS Code theme</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
            <small className="ws-field__hint">
              {themeMode === 'auto'
                ? 'Dashboard, Setup, Settings, and Incident Studio track your active VS Code color theme.'
                : themeMode === 'light'
                  ? 'Workspai webviews stay on the light palette regardless of your editor theme.'
                  : 'Workspai webviews stay on the dark palette regardless of your editor theme.'}
            </small>
          </label>
        </article>

        <article className="ws-card ws-settings-card ws-settings-card--muted">
          <div className="ws-settings-card-head">
            <Settings2 size={15} />
            <div>
              <h3>More settings</h3>
              <p>Timeouts, telemetry, and advanced AI controls stay in VS Code settings for now.</p>
            </div>
          </div>
          <button
            type="button"
            className="ws-btn"
            onClick={() => vscode.postMessage('openWorkspaiExtensionSettings')}
          >
            <ExternalLink size={13} />
            Open Workspai extension settings
          </button>
        </article>
      </div>
    </section>
  );
}
