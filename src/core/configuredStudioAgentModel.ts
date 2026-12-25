import type * as vscode from 'vscode';
import { askConfiguredAIProviderForToolAction } from './aiProviderService.js';
import {
  ContractStudioAgentModelAdapter,
  type StudioAgentConversationMessage,
} from './studioAgentModelProtocol.js';
import type { StudioAgentPersistedSession } from './studioAgentEvents.js';
import type { AIMessagePathIdentity } from './aiService.js';
import { readWorkspaiSettings, type WorkspaiSettingsSnapshot } from './workspaiSettingsBridge.js';
import { inspectConfiguredStudioModelCapabilities } from './studioModelCapabilityAssessment.js';

/** One provider/model adapter for sidebar, native Chat and governed continuations. */
export function createConfiguredStudioAgentModel(input: {
  context: vscode.ExtensionContext;
  objective: string;
  token?: vscode.CancellationToken;
  modelId?: string;
  providerSettings?: WorkspaiSettingsSnapshot;
  pathIdentities?: ReadonlyArray<AIMessagePathIdentity>;
  restoredSession?: StudioAgentPersistedSession;
  history?: StudioAgentConversationMessage[];
  reviewAnswerDelivery?: boolean;
}): ContractStudioAgentModelAdapter {
  // A resumed request gets a new adapter and may try the selected model again.
  const quotaFailures = new Map<string, unknown>();
  const providerSettings = input.providerSettings ?? readWorkspaiSettings();
  const model = new ContractStudioAgentModelAdapter(
    input.objective,
    async (_prompt, request) => {
      const response = await askConfiguredAIProviderForToolAction(
        input.context,
        request.messages,
        request.tools,
        input.token,
        input.modelId,
        input.pathIdentities,
        request.onProgress,
        quotaFailures,
        providerSettings
      );
      const resolution = {
        provider: response.provider,
        modelId: response.modelId,
        requestedModelId: response.requestedModelId,
        fallback: response.fallback,
        attempts: response.attempts,
        inputTokens: response.inputTokens,
        outputTokens: response.outputTokens,
        tokenUsageSource: response.tokenUsageSource,
        toolTransport: response.toolTransport ?? ('native' as const),
      };
      return response.type === 'tool'
        ? {
            callId: response.callId,
            toolName: response.toolName,
            input: response.input,
            resolution,
          }
        : { type: 'text', text: response.text, resolution };
    },
    input.restoredSession,
    input.history,
    async (_modelContext, imageInputRequired, exposedToolCount) => {
      const requestedModelId =
        providerSettings.aiProvider === 'vscode-lm'
          ? input.modelId?.trim() || providerSettings.preferredModel
          : providerSettings.customAIModel;
      return inspectConfiguredStudioModelCapabilities({
        provider: providerSettings.aiProvider,
        requestedModelId,
        exposedToolCount,
        imageInputRequired,
      });
    }
  );
  model.enableToolDeferral();
  model.enableEfficientContext();
  if (input.reviewAnswerDelivery) {
    model.enableAnswerDeliveryReview();
  }
  return model;
}
