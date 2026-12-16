import * as vscode from 'vscode';
import { askConfiguredAIProviderForToolAction } from '../../core/aiProviderService.js';
import { discoverOllamaModels } from '../../core/ollamaModelDiscovery.js';
import { changeOllamaModel, ollamaLocalEndpoint } from '../../core/ollamaModelOperations.js';
import { readWorkspaiSettings } from '../../core/workspaiSettingsBridge.js';
import {
  isLocalModelId,
  isSameOllamaModel,
  LOCAL_MODEL_CATALOG,
  LOCAL_MODEL_OPERATIONS,
  LOCAL_MODELS_VERSION,
  type LocalModelEvent,
  type LocalModelOperation,
  type LocalModelState,
} from '../../contracts/localModels.js';
import type { WorkspaiSettingsMessageHost } from './welcomePanelWorkspaiSettingsMessages.js';

const jobs = new WeakMap<vscode.ExtensionContext, { id: string; abort: AbortController }>();
export const LOCAL_MODEL_COMMANDS = [
  'runLocalModelOperation',
  'cancelLocalModelOperation',
] as const;

export async function handleLocalModelMessage(
  host: WorkspaiSettingsMessageHost,
  command: string,
  data?: Record<string, unknown>
): Promise<boolean> {
  const requestId = data?.requestId;
  if (
    data?.schemaVersion !== LOCAL_MODELS_VERSION ||
    typeof requestId !== 'string' ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(requestId)
  ) {
    return true;
  }
  const active = jobs.get(host.context);
  if (command === 'cancelLocalModelOperation') {
    if (active?.id === requestId) {
      active.abort.abort();
    }
    return true;
  }

  const model = data?.model;
  const operation = data?.operation as LocalModelOperation;
  if (!isLocalModelId(model) || !LOCAL_MODEL_OPERATIONS.includes(operation)) {
    return true;
  }
  const send = (event: LocalModelState) =>
    host.postWebviewMessage('localModelOperation', {
      ...event,
      schemaVersion: LOCAL_MODELS_VERSION,
      requestId,
      model,
      operation,
    } satisfies LocalModelEvent);

  const settings = readWorkspaiSettings();
  const baseUrl = settings.customAIBaseUrl;
  if (
    settings.aiProvider !== 'ollama' ||
    data?.baseUrl !== baseUrl ||
    !ollamaLocalEndpoint(baseUrl, 'tags')
  ) {
    send({
      status: 'failed',
      message: 'Save a localhost Ollama connection before managing models.',
    });
    return true;
  }
  if (active) {
    send({ status: 'failed', message: 'Another local model operation is already active.' });
    return true;
  }
  const entry = LOCAL_MODEL_CATALOG.models.find((item) => item.model === model);
  if (operation === 'pull' && !entry) {
    send({ status: 'failed', message: 'Choose a tag from the Workspai catalog.' });
    return true;
  }
  const abort = new AbortController();
  jobs.set(host.context, { id: requestId, abort });
  send({ status: 'running' });

  const stillSelected = () => {
    const current = readWorkspaiSettings();
    return current.aiProvider === 'ollama' && current.customAIBaseUrl === baseUrl;
  };
  const removesActiveModel = () =>
    operation === 'remove' && isSameOllamaModel(readWorkspaiSettings().customAIModel, model);
  try {
    const before = await discoverOllamaModels(baseUrl);
    abort.signal.throwIfAborted();
    if (before.status !== 'ready') {
      send({ status: 'failed', message: before.reason });
      return true;
    }
    const installed = before.models.some((name) => isSameOllamaModel(name, model));
    if ((operation === 'pull') === installed) {
      send({
        status: 'failed',
        message: installed
          ? 'This model is already installed.'
          : 'The model is no longer installed.',
      });
      return true;
    }
    if (!stillSelected()) {
      send({ status: 'failed', message: 'The saved Ollama connection changed.' });
      return true;
    }
    if (removesActiveModel()) {
      send({
        status: 'failed',
        message: 'Choose a different active model before removing this one.',
      });
      return true;
    }

    if (operation === 'probe') {
      const cancellation = new vscode.CancellationTokenSource();
      const cancel = () => cancellation.cancel();
      const deadline = setTimeout(cancel, 45_000);
      abort.signal.addEventListener('abort', cancel, { once: true });
      try {
        const reply = await askConfiguredAIProviderForToolAction(
          host.context,
          [
            {
              role: 'user',
              content: 'Call local_model_check with value "ready". Do not answer in prose.',
            },
          ],
          [
            {
              name: 'local_model_check',
              description: 'Report the supplied test value.',
              inputSchema: {
                type: 'object',
                properties: { value: { type: 'string', const: 'ready' } },
                required: ['value'],
                additionalProperties: false,
              },
            },
          ],
          cancellation.token,
          undefined,
          [],
          undefined,
          undefined,
          { ...settings, customAIModel: model, aiStreamTimeoutMs: 45_000 }
        );
        abort.signal.throwIfAborted();
        const valid =
          reply.type === 'tool' &&
          reply.toolName === 'local_model_check' &&
          Object.keys(reply.input).length === 1 &&
          reply.input.value === 'ready';
        send(
          valid
            ? {
                status: 'succeeded',
                message:
                  reply.toolTransport === 'json'
                    ? 'Structured fallback passed this tool-call test.'
                    : 'Native tool calling passed this test.',
              }
            : { status: 'failed', message: 'No valid tool call was observed from this model.' }
        );
      } finally {
        clearTimeout(deadline);
        abort.signal.removeEventListener('abort', cancel);
        cancellation.dispose();
      }
      return true;
    }

    const label = operation === 'pull' ? 'Download model' : 'Remove model';
    const target = new URL(baseUrl).host;
    const confirmed = await vscode.window.showWarningMessage(
      operation === 'pull' ? `Download ${model} on ${target}?` : `Remove ${model} from ${target}?`,
      {
        modal: true,
        detail:
          entry && operation === 'pull'
            ? `Approximate download: ${entry.downloadGB} GB. This address is on the VS Code extension host.`
            : 'The model store belongs to the connected Ollama instance.',
      },
      label
    );
    if (confirmed !== label || abort.signal.aborted) {
      send({ status: 'cancelled', message: 'No model operation was started.' });
      return true;
    }
    if (!stillSelected() || removesActiveModel()) {
      send({ status: 'failed', message: 'The active model or saved connection changed.' });
      return true;
    }
    await changeOllamaModel({
      model,
      baseUrl,
      operation,
      signal: AbortSignal.any([
        abort.signal,
        AbortSignal.timeout(operation === 'pull' ? 3_600_000 : 15_000),
      ]),
      onProgress: (progress) => send({ status: 'running', progress }),
    });
    const after = await discoverOllamaModels(baseUrl);
    abort.signal.throwIfAborted();
    if (
      after.status !== 'ready' ||
      after.models.some((name) => isSameOllamaModel(name, model)) !== (operation === 'pull')
    ) {
      send({
        status: 'failed',
        message:
          'Ollama did not confirm the requested inventory change. Refresh the installed list.',
      });
    } else {
      send({
        status: 'succeeded',
        message:
          operation === 'pull' ? 'Model downloaded and detected.' : 'Model removed from Ollama.',
      });
    }
  } catch {
    send(
      abort.signal.aborted
        ? {
            status: 'cancelled',
            message: 'The request was cancelled. Refresh the installed list to check Ollama.',
          }
        : {
            status: 'failed',
            message:
              'Ollama could not complete the request. Check the server, available space, or model compatibility.',
          }
    );
  } finally {
    jobs.delete(host.context);
  }
  return true;
}
