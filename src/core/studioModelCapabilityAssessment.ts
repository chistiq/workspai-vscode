import type * as vscode from 'vscode';
import type { AIProviderKind } from './aiProviderCatalog.js';

export type StudioCapabilityState = 'supported' | 'unsupported' | 'unknown' | 'not-required';
export type StudioCapabilityEvidence =
  | 'vscode-model-advertisement'
  | 'workspai-runtime-contract'
  | 'provider-does-not-advertise'
  | 'not-observed';

export interface StudioModelCapabilityAssessment {
  schemaVersion: 'workspai.studio-model-capability-assessment.v1';
  assessedAt: string;
  status: 'ready' | 'caution' | 'unavailable';
  provider: AIProviderKind;
  requestedModelId: string;
  resolvedModelId?: string;
  recommendedFallbackModelId?: string;
  modelSelection: 'resolved' | 'provider-configured' | 'unavailable';
  request: {
    exposedToolCount: number;
    imageInputRequired: boolean;
  };
  capabilities: {
    toolCalling: {
      state: StudioCapabilityState;
      evidence: StudioCapabilityEvidence;
      maxTools?: number;
      detail: string;
    };
    imageInput: {
      state: StudioCapabilityState;
      evidence: StudioCapabilityEvidence;
      detail: string;
    };
    structuredOutput: {
      state: StudioCapabilityState;
      evidence: StudioCapabilityEvidence;
      detail: string;
    };
    contextWindow: {
      state: 'advertised' | 'unknown';
      evidence: StudioCapabilityEvidence;
      maxInputTokens?: number;
    };
    quota: {
      state: 'not-observed';
      evidence: 'not-observed';
      detail: string;
    };
  };
  toolTransport: 'native-preferred-with-json-fallback' | 'runtime-negotiated' | 'unavailable';
  warnings: string[];
}

type AdvertisedModel = {
  modelId: string;
  maxInputTokens?: number;
  toolCalling?: boolean | number;
  imageInput?: boolean;
};

function normalizedTokenLimit(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function modelAdvertisement(model: vscode.LanguageModelChat): AdvertisedModel {
  const advertised = model as vscode.LanguageModelChat & {
    capabilities?: { toolCalling?: boolean | number; imageInput?: boolean };
  };
  const toolCalling = advertised.capabilities?.toolCalling;
  return {
    modelId: model.name || model.id,
    ...(normalizedTokenLimit(model.maxInputTokens) !== undefined
      ? { maxInputTokens: normalizedTokenLimit(model.maxInputTokens) }
      : {}),
    ...(typeof toolCalling === 'boolean' ||
    (typeof toolCalling === 'number' && Number.isSafeInteger(toolCalling) && toolCalling >= 0)
      ? { toolCalling }
      : {}),
    ...(typeof advertised.capabilities?.imageInput === 'boolean'
      ? { imageInput: advertised.capabilities.imageInput }
      : {}),
  };
}

function toolSupport(advertised: AdvertisedModel | undefined, toolCount: number) {
  if (!advertised || advertised.toolCalling === undefined) {
    return {
      state: 'unknown' as const,
      evidence: advertised
        ? ('vscode-model-advertisement' as const)
        : ('provider-does-not-advertise' as const),
      detail: advertised
        ? 'The selected VS Code model did not declare tool-calling support.'
        : 'The configured provider does not expose per-model tool-calling metadata.',
    };
  }
  if (advertised.toolCalling === false) {
    return {
      state: 'unsupported' as const,
      evidence: 'vscode-model-advertisement' as const,
      detail: 'The selected VS Code model declares native tool calling unsupported.',
    };
  }
  if (typeof advertised.toolCalling === 'number') {
    return {
      state:
        advertised.toolCalling >= toolCount ? ('supported' as const) : ('unsupported' as const),
      evidence: 'vscode-model-advertisement' as const,
      maxTools: advertised.toolCalling,
      detail:
        advertised.toolCalling >= toolCount
          ? `The selected model advertises capacity for ${advertised.toolCalling} tool(s).`
          : `The selected model advertises a ${advertised.toolCalling}-tool limit; ${toolCount} tools are exposed in this turn.`,
    };
  }
  return {
    state: 'supported' as const,
    evidence: 'vscode-model-advertisement' as const,
    detail: 'The selected VS Code model advertises native tool calling.',
  };
}

function imageSupport(advertised: AdvertisedModel | undefined, required: boolean) {
  if (!advertised || advertised.imageInput === undefined) {
    return {
      state: 'unknown' as const,
      evidence: advertised
        ? ('vscode-model-advertisement' as const)
        : ('provider-does-not-advertise' as const),
      detail: advertised
        ? 'The selected VS Code model did not declare image-input support.'
        : 'The configured provider does not expose per-model image-input metadata.',
    };
  }
  return {
    state: advertised.imageInput ? ('supported' as const) : ('unsupported' as const),
    evidence: 'vscode-model-advertisement' as const,
    detail: advertised.imageInput
      ? 'The selected VS Code model advertises image input.'
      : required
        ? 'The selected VS Code model does not advertise image input required by this request.'
        : 'The selected VS Code model does not advertise image input; this request does not include images.',
  };
}

export function assessStudioModelCapabilities(input: {
  provider: AIProviderKind;
  requestedModelId: string;
  exposedToolCount: number;
  imageInputRequired: boolean;
  advertisedModel?: AdvertisedModel;
  recommendedFallbackModelId?: string;
  modelSelection: StudioModelCapabilityAssessment['modelSelection'];
  unavailableReason?: string;
  assessedAt?: string;
}): StudioModelCapabilityAssessment {
  const advertised = input.advertisedModel;
  const tools = toolSupport(advertised, input.exposedToolCount);
  const images = imageSupport(advertised, input.imageInputRequired);
  const contextWindow = normalizedTokenLimit(advertised?.maxInputTokens);
  const warnings: string[] = [];

  if (tools.state === 'unknown') {
    warnings.push(
      'Native tool-calling support is not confirmed before the request. Workspai will negotiate the provider transport and can use its JSON tool protocol when needed.'
    );
  } else if (tools.state === 'unsupported') {
    warnings.push(
      'The selected model does not advertise enough native tool-calling capacity. Workspai will try its JSON tool protocol; execution remains governed by the extension.'
    );
  }
  if (input.imageInputRequired && images.state === 'unknown') {
    warnings.push(
      'Image-input support is not confirmed before the request. The live provider response will determine whether this model can process the attached images.'
    );
  } else if (input.imageInputRequired && images.state === 'unsupported') {
    warnings.push(
      input.recommendedFallbackModelId
        ? `The selected model does not advertise image input. A compatible VS Code model is available for fallback: ${input.recommendedFallbackModelId}.`
        : 'The selected model does not advertise image input. Workspai will use an eligible compatible fallback when one is available.'
    );
  }
  if (!contextWindow) {
    warnings.push(
      'The provider did not advertise a context limit. Context capacity will be confirmed by the live request.'
    );
  }
  if (input.unavailableReason) {
    warnings.push(input.unavailableReason);
  }

  const status = input.unavailableReason
    ? 'unavailable'
    : warnings.length > 0
      ? 'caution'
      : 'ready';
  const toolTransport =
    input.provider === 'vscode-lm' ? 'native-preferred-with-json-fallback' : 'runtime-negotiated';

  return {
    schemaVersion: 'workspai.studio-model-capability-assessment.v1',
    assessedAt: input.assessedAt ?? new Date().toISOString(),
    status,
    provider: input.provider,
    requestedModelId: input.requestedModelId,
    ...(advertised?.modelId ? { resolvedModelId: advertised.modelId } : {}),
    ...(input.recommendedFallbackModelId
      ? { recommendedFallbackModelId: input.recommendedFallbackModelId }
      : {}),
    modelSelection: input.modelSelection,
    request: {
      exposedToolCount: Math.max(0, Math.trunc(input.exposedToolCount)),
      imageInputRequired: input.imageInputRequired,
    },
    capabilities: {
      toolCalling: tools,
      imageInput: images,
      structuredOutput: {
        state: 'not-required',
        evidence: 'workspai-runtime-contract',
        detail:
          'This agent flow validates tool names, inputs, scope, and approval in the extension; provider-specific JSON-schema output mode is not required.',
      },
      contextWindow: {
        state: contextWindow ? 'advertised' : 'unknown',
        evidence: advertised ? 'vscode-model-advertisement' : 'provider-does-not-advertise',
        ...(contextWindow ? { maxInputTokens: contextWindow } : {}),
      },
      quota: {
        state: 'not-observed',
        evidence: 'not-observed',
        detail:
          'Providers do not expose a reliable remaining-quota value here; live responses and quota errors are recorded during the session.',
      },
    },
    toolTransport: input.unavailableReason ? 'unavailable' : toolTransport,
    warnings,
  };
}

export async function inspectConfiguredStudioModelCapabilities(input: {
  provider: AIProviderKind;
  requestedModelId: string;
  exposedToolCount: number;
  imageInputRequired: boolean;
}): Promise<StudioModelCapabilityAssessment> {
  if (input.provider !== 'vscode-lm') {
    return assessStudioModelCapabilities({
      ...input,
      modelSelection: 'provider-configured',
    });
  }

  try {
    const { listCallableVSCodeModels, selectModelForPreference } =
      await import('./aiModelSelection.js');
    const models = await listCallableVSCodeModels();
    const selected = await selectModelForPreference(input.requestedModelId, models);
    const selectedModelId = selected.model.vendor
      ? `${selected.model.vendor}/${selected.model.id}`
      : selected.model.id;
    const compatibleFallback = input.imageInputRequired
      ? models.find((model) => {
          const advertised = model as vscode.LanguageModelChat & {
            capabilities?: { imageInput?: boolean };
          };
          const modelId = model.vendor ? `${model.vendor}/${model.id}` : model.id;
          return modelId !== selectedModelId && advertised.capabilities?.imageInput === true;
        })
      : undefined;
    return assessStudioModelCapabilities({
      ...input,
      advertisedModel: modelAdvertisement(selected.model),
      ...(compatibleFallback
        ? { recommendedFallbackModelId: compatibleFallback.name || compatibleFallback.id }
        : {}),
      modelSelection: 'resolved',
    });
  } catch {
    return assessStudioModelCapabilities({
      ...input,
      modelSelection: 'unavailable',
      unavailableReason:
        'The selected VS Code model could not be resolved before the request. Runtime model selection will report the actionable provider error.',
    });
  }
}
