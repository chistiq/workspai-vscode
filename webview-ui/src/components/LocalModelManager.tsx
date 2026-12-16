import { useEffect, useId, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { normalizeExtensionWebviewMessage } from '@workspai-contracts/webviewProtocol';
import {
  LOCAL_MODEL_CATALOG,
  LOCAL_MODELS_VERSION,
  isSameOllamaModel,
  type LocalModelEvent,
  type LocalModelOperation,
  type LocalModelRequest,
  type LocalModelTicket,
} from '@workspai-contracts/localModels';
import type { OllamaModelDiscovery } from '../../../src/core/ollamaModelDiscovery';
import { vscode } from '@/vscode';

function cancelOperation(requestId: string) {
  vscode.postMessage('cancelLocalModelOperation', {
    schemaVersion: LOCAL_MODELS_VERSION,
    requestId,
  } satisfies LocalModelTicket);
}

export function LocalModelManager({
  baseUrl,
  models,
  activeModel,
  blockedReason,
  discovery,
  onRefresh,
}: {
  baseUrl: string;
  models: string[];
  activeModel?: string;
  blockedReason?: string;
  discovery: OllamaModelDiscovery | null;
  onRefresh: () => void;
}) {
  const [tab, setTab] = useState<'catalog' | 'installed'>('catalog');
  const statusId = useId();
  const [event, setEvent] = useState<LocalModelEvent>();
  const request = useRef<{ id: string; model: string; operation: LocalModelOperation } | undefined>(
    undefined
  );
  const acknowledgment = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const refresh = useRef(onRefresh);
  refresh.current = onRefresh;

  useEffect(() => {
    const receive = (message: MessageEvent) => {
      const incoming = normalizeExtensionWebviewMessage(message.data);
      const data = incoming?.data;
      if (
        incoming?.command !== 'localModelOperation' ||
        !request.current ||
        data?.schemaVersion !== LOCAL_MODELS_VERSION ||
        data.requestId !== request.current.id ||
        data.model !== request.current.model ||
        data.operation !== request.current.operation
      ) {
        return;
      }
      const result = data as LocalModelEvent;
      clearTimeout(acknowledgment.current);
      setEvent(result);
      if (result.status !== 'running') {
        request.current = undefined;
        if (result.operation !== 'probe') {
          refresh.current();
        }
      }
    };
    setEvent(undefined);
    window.addEventListener('message', receive);
    return () => {
      window.removeEventListener('message', receive);
      clearTimeout(acknowledgment.current);
      if (request.current) {
        cancelOperation(request.current.id);
        request.current = undefined;
      }
    };
  }, [baseUrl]);

  const busy = event?.status === 'running';
  const ready = discovery?.status === 'ready';
  const actionsDisabled = Boolean(blockedReason) || busy || !ready;
  const launch = (model: string, operation: LocalModelOperation) => {
    if (request.current || actionsDisabled) {
      return;
    }
    const requestId = crypto.randomUUID();
    const payload = {
      schemaVersion: LOCAL_MODELS_VERSION,
      model,
      operation,
      requestId,
    } as const;
    request.current = { id: requestId, model, operation };
    setEvent({ ...payload, status: 'running' });
    acknowledgment.current = setTimeout(() => {
      cancelOperation(requestId);
      request.current = undefined;
      setEvent({
        ...payload,
        status: 'failed',
        message: 'The extension host did not respond. Reopen AI & Models and try again.',
      });
    }, 8_000);
    vscode.postMessage('runLocalModelOperation', {
      ...payload,
      baseUrl,
    } satisfies LocalModelRequest);
  };

  return (
    <section className="ws-field" aria-label="Local Models">
      <h4>Local Models</h4>
      <span className="ws-settings-meta">Ollama on the VS Code extension host · {baseUrl}</span>
      <div className="ws-settings-row">
        <button
          type="button"
          className="ws-btn ws-btn--ghost"
          disabled={Boolean(blockedReason) || busy || !discovery}
          aria-describedby={statusId}
          onClick={onRefresh}
        >
          <RefreshCw size={13} className={discovery ? undefined : 'workspai-spinner'} />
          {discovery?.status === 'unavailable'
            ? 'Retry Ollama connection'
            : 'Detect installed models'}
        </button>
        <span className="ws-settings-meta" id={statusId} role="status">
          {blockedReason ||
            (busy
              ? 'A model operation is in progress.'
              : !discovery
                ? 'Checking Ollama before enabling model downloads…'
                : discovery.status === 'unavailable'
                  ? discovery.reason
                  : 'Connected to Ollama.')}
        </span>
      </div>
      <div className="ws-settings-row" role="group" aria-label="Local model views">
        <button
          type="button"
          className="ws-btn"
          aria-pressed={tab === 'catalog'}
          onClick={() => setTab('catalog')}
        >
          Recommended
        </button>
        <button
          type="button"
          className="ws-btn"
          aria-pressed={tab === 'installed'}
          onClick={() => setTab('installed')}
        >
          Installed
        </button>
      </div>
      {tab === 'catalog' ? (
        <div className="ws-field">
          {LOCAL_MODEL_CATALOG.models.map((item) => (
            <div className="ws-field" key={item.model}>
              <strong>{item.label}</strong>
              <span className="ws-settings-meta">
                {item.use} · about {item.downloadGB} GB download
              </span>
              <code>{item.model}</code>
              {models.some((model) => isSameOllamaModel(model, item.model)) ? (
                <span>Installed</span>
              ) : (
                <button
                  className="ws-btn"
                  type="button"
                  disabled={actionsDisabled}
                  aria-describedby={statusId}
                  onClick={() => launch(item.model, 'pull')}
                >
                  Download {item.label}
                </button>
              )}
            </div>
          ))}
          <a href="https://ollama.com/search?c=local">Browse current tags on Ollama</a>
        </div>
      ) : (
        <div className="ws-field">
          {models.length ? (
            models.map((model) => (
              <div className="ws-field" key={model}>
                <code>
                  {model}
                  {model === activeModel ? ' · Active' : ''}
                </code>
                <div className="ws-settings-row">
                  <button
                    className="ws-btn"
                    type="button"
                    aria-label={`Test tool calling for ${model}`}
                    disabled={actionsDisabled}
                    onClick={() => launch(model, 'probe')}
                  >
                    Test tool calling
                  </button>
                  <button
                    className="ws-btn"
                    type="button"
                    aria-label={`Remove ${model}`}
                    disabled={actionsDisabled || activeModel === model}
                    onClick={() => launch(model, 'remove')}
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))
          ) : ready ? (
            <span className="ws-settings-meta">No installed local models detected.</span>
          ) : null}
        </div>
      )}
      {event ? (
        <div className="ws-field" role="status">
          <span>
            {event.model} ·{' '}
            {event.status === 'running'
              ? event.progress
                ? 'Downloading…'
                : 'Waiting for Ollama…'
              : event.message}
          </span>
          {event.status === 'running' ? (
            <>
              {event.operation === 'pull' && (
                <progress
                  aria-label="Download progress"
                  max={event.progress?.total || undefined}
                  value={event.progress?.completed}
                />
              )}
              <button
                type="button"
                className="ws-btn"
                onClick={() => cancelOperation(event.requestId)}
              >
                Cancel request
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
