export const LOCAL_MODELS_VERSION = 'workspai.local-models.v1' as const;

/** Reviewed Ollama tags. Sizes are upstream download estimates, not memory estimates. */
export const LOCAL_MODEL_CATALOG = {
  schemaVersion: LOCAL_MODELS_VERSION,
  runtime: 'ollama',
  models: [
    { model: 'qwen3.5:4b-q4_K_M', label: 'Qwen 3.5 · 4B', use: 'Everyday chat', downloadGB: 3.3 },
    {
      model: 'qwen3.5:9b-q4_K_M',
      label: 'Qwen 3.5 · 9B',
      use: 'Chat and tool use',
      downloadGB: 6.6,
    },
    {
      model: 'qwen2.5-coder:7b-instruct-q4_K_M',
      label: 'Qwen 2.5 Coder · 7B',
      use: 'Code assistance',
      downloadGB: 4.7,
    },
  ],
} as const;

export const LOCAL_MODEL_OPERATIONS = ['pull', 'remove', 'probe'] as const;
export type LocalModelOperation = (typeof LOCAL_MODEL_OPERATIONS)[number];
export type LocalModelProgress = { completed: number; total: number };
export type LocalModelTicket = {
  schemaVersion: typeof LOCAL_MODELS_VERSION;
  requestId: string;
};
export type LocalModelRequest = LocalModelTicket & {
  model: string;
  operation: LocalModelOperation;
  baseUrl: string;
};
export type LocalModelState =
  | { status: 'running'; progress?: LocalModelProgress }
  | { status: 'succeeded' | 'failed' | 'cancelled'; message: string };
export type LocalModelEvent = Omit<LocalModelRequest, 'baseUrl'> & LocalModelState;

export function isLocalModelId(model: unknown): model is string {
  return (
    typeof model === 'string' &&
    /^[a-z0-9][a-z0-9_./:-]{0,255}$/i.test(model) &&
    !/(?:^|[:-])cloud(?:[.:-]|$)/i.test(model)
  );
}

function ollamaModelIdentity(id: string): string {
  const [model, namespace = 'library', host = 'registry.ollama.ai', ...extra] = id
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')
    .reverse();
  if (!model || !namespace || !host || extra.length) {
    return '';
  }
  return `${host}/${namespace}/${model.includes(':') ? model : `${model}:latest`}`;
}

export function isSameOllamaModel(left: string, right: string): boolean {
  const identity = ollamaModelIdentity(left);
  return Boolean(identity && identity === ollamaModelIdentity(right));
}
