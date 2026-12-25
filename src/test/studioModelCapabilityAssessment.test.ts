import { describe, expect, it } from 'vitest';
import { assessStudioModelCapabilities } from '../core/studioModelCapabilityAssessment.js';

describe('Studio model capability assessment', () => {
  it('uses only advertised VS Code capabilities and reports request-specific limits', () => {
    const assessment = assessStudioModelCapabilities({
      provider: 'vscode-lm',
      requestedModelId: 'copilot/gpt-test',
      exposedToolCount: 4,
      imageInputRequired: true,
      advertisedModel: {
        modelId: 'GPT Test',
        maxInputTokens: 32_000,
        toolCalling: 2,
        imageInput: false,
      },
      recommendedFallbackModelId: 'copilot/vision-model',
      modelSelection: 'resolved',
    });

    expect(assessment).toMatchObject({
      status: 'caution',
      provider: 'vscode-lm',
      resolvedModelId: 'GPT Test',
      recommendedFallbackModelId: 'copilot/vision-model',
      request: { exposedToolCount: 4, imageInputRequired: true },
      capabilities: {
        toolCalling: { state: 'unsupported', maxTools: 2 },
        imageInput: { state: 'unsupported' },
        structuredOutput: { state: 'not-required', evidence: 'workspai-runtime-contract' },
        contextWindow: { state: 'advertised', maxInputTokens: 32_000 },
        quota: { state: 'not-observed' },
      },
      toolTransport: 'native-preferred-with-json-fallback',
    });
    expect(assessment.warnings).toHaveLength(2);
  });

  it('keeps unadvertised external-provider features unknown and records runtime negotiation', () => {
    const assessment = assessStudioModelCapabilities({
      provider: 'openrouter',
      requestedModelId: 'openrouter/free',
      exposedToolCount: 12,
      imageInputRequired: false,
      modelSelection: 'provider-configured',
    });

    expect(assessment).toMatchObject({
      status: 'caution',
      modelSelection: 'provider-configured',
      capabilities: {
        toolCalling: { state: 'unknown', evidence: 'provider-does-not-advertise' },
        imageInput: { state: 'unknown', evidence: 'provider-does-not-advertise' },
        contextWindow: { state: 'unknown' },
        quota: { state: 'not-observed' },
      },
      toolTransport: 'runtime-negotiated',
    });
    expect(assessment.warnings.join(' ')).toContain('JSON tool protocol');
  });

  it('does not warn about image support when the request contains no images', () => {
    const assessment = assessStudioModelCapabilities({
      provider: 'vscode-lm',
      requestedModelId: 'gpt-test',
      exposedToolCount: 1,
      imageInputRequired: false,
      advertisedModel: { modelId: 'GPT Test', toolCalling: true, imageInput: false },
      modelSelection: 'resolved',
    });

    expect(assessment.warnings.some((warning) => /image input/u.test(warning))).toBe(false);
  });

  it('reports an unresolved VS Code model as unavailable without inferring model features', () => {
    const assessment = assessStudioModelCapabilities({
      provider: 'vscode-lm',
      requestedModelId: 'missing-model',
      exposedToolCount: 1,
      imageInputRequired: false,
      modelSelection: 'unavailable',
      unavailableReason: 'Model selection was unavailable.',
    });

    expect(assessment).toMatchObject({
      status: 'unavailable',
      modelSelection: 'unavailable',
      capabilities: {
        toolCalling: { state: 'unknown' },
        imageInput: { state: 'unknown' },
        contextWindow: { state: 'unknown' },
      },
      toolTransport: 'unavailable',
    });
  });
});
