import { useEffect, useState } from 'react';
import { normalizeExtensionWebviewMessage } from '@workspai-contracts/webviewProtocol';
import { isSameOllamaModel } from '@workspai-contracts/localModels';
import type { OllamaModelDiscovery } from '../../../src/core/ollamaModelDiscovery';
import { vscode } from '@/vscode';
import { LocalModelManager } from './LocalModelManager';

export function OllamaModels({
  baseUrl,
  selectedModel,
  blockedReason,
  onSelect,
}: {
  baseUrl: string;
  selectedModel: string;
  blockedReason?: string;
  onSelect: (model: string) => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<
    (OllamaModelDiscovery & { baseUrl: string; attempt: number }) | null
  >(null);
  const current = result?.baseUrl === baseUrl && result.attempt === attempt ? result : null;

  useEffect(() => {
    const requestId = crypto.randomUUID();
    const receive = (event: MessageEvent) => {
      const message = normalizeExtensionWebviewMessage(event.data);
      if (message?.command !== 'ollamaModelsDiscovered' || message.data?.requestId !== requestId)
        return;
      const { status, models, reason } = message.data;
      if (status === 'ready' && Array.isArray(models)) {
        setResult({
          status,
          models: models.filter((model): model is string => typeof model === 'string'),
          baseUrl,
          attempt,
        });
      } else if (status === 'unavailable' && typeof reason === 'string') {
        setResult({ status, reason, baseUrl, attempt });
      } else {
        return;
      }
      clearTimeout(timer);
      window.removeEventListener('message', receive);
    };
    const timer = setTimeout(() => {
      window.removeEventListener('message', receive);
      setResult({
        status: 'unavailable',
        reason: 'Model detection timed out. Try again when Ollama is running.',
        baseUrl,
        attempt,
      });
    }, 6_000);
    window.addEventListener('message', receive);
    vscode.postMessage('discoverOllamaModels', { requestId, baseUrl });
    return () => {
      window.removeEventListener('message', receive);
      clearTimeout(timer);
    };
  }, [baseUrl, attempt]);

  const models = current?.status === 'ready' ? current.models : [];
  const activeModel = models.find((model) => isSameOllamaModel(model, selectedModel));
  return (
    <div className="ws-field">
      {models.length ? (
        <label className="ws-field">
          <span className="ws-field__label">Installed Ollama models</span>
          <select
            value={activeModel ?? ''}
            onChange={(event) => onSelect(event.target.value)}
            disabled={Boolean(blockedReason)}
          >
            <option value="" disabled>
              Choose an installed model
            </option>
            {models.map((model) => (
              <option key={model} value={model}>
                {model}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <LocalModelManager
        baseUrl={baseUrl}
        models={models}
        activeModel={activeModel}
        blockedReason={blockedReason}
        discovery={current}
        onRefresh={() => setAttempt((value) => value + 1)}
      />
    </div>
  );
}
