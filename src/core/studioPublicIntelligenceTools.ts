import path from 'node:path';
import * as vscode from 'vscode';
import { inspectStudioWorkspaceInventory } from './studioWorkspaceInventory.js';
import { studioWorkspaceIntelligenceReaders } from './studioWorkspaceIntelligenceReads.js';
import { projectStudioGraphObservation } from './studioGraphObservation.js';
import { waitForStudioLanguageProvider } from './studioLanguageProvider.js';
import { buildStudioCliCatalog, buildStudioWorkspaiArchitecture } from './studioCliKnowledge.js';
import { buildStudioWorkspaiKnowledge } from './studioWorkspaiKnowledge.js';
import { inspectCreateModuleCatalog } from './projectCreationModules.js';
import { runRapidkitStreaming } from './streamingRapidkitRunner.js';

type Input = Record<string, unknown>;
type ToolDefinition = {
  name: string;
  label: string;
  keys: readonly string[];
  needsFolder: (input: Input) => boolean;
};

const TOOLS: readonly ToolDefinition[] = [
  {
    name: 'workspai_workspace_inventory',
    label: 'Read Workspai workspace ownership and inventory',
    keys: ['folder'],
    needsFolder: () => true,
  },
  {
    name: 'workspai_graph_search',
    label: 'Search Workspai Graph evidence',
    keys: [
      'folder',
      'query',
      'project',
      'limit',
      'operation',
      'target',
      'kind',
      'scope',
      'expectedGraphHash',
    ],
    needsFolder: () => true,
  },
  {
    name: 'workspai_agent_context',
    label: 'Prepare task-scoped Workspai capability context',
    keys: ['folder', 'project', 'task', 'path', 'view', 'limit', 'maxBytes'],
    needsFolder: () => true,
  },
  {
    name: 'workspai_project_agent_entry',
    label: 'Inspect the canonical Workspai project agent entry',
    keys: ['folder', 'project'],
    needsFolder: () => true,
  },
  {
    name: 'workspai_project_commands',
    label: 'Inspect project-specific commands and runtime capabilities',
    keys: ['folder', 'project'],
    needsFolder: () => true,
  },
  {
    name: 'workspai_project_lifecycle',
    label: 'Plan the closest project lifecycle check',
    keys: ['folder', 'project', 'path', 'checks'],
    needsFolder: () => true,
  },
  {
    name: 'workspai_cli_commands',
    label: 'Search the versioned or installed Workspai CLI command catalog',
    keys: ['folder', 'source', 'query', 'offset', 'limit', 'includeDetails'],
    needsFolder: (input) => input.source !== 'bundled',
  },
  {
    name: 'workspai_cli_help',
    label: 'Read exact Workspai CLI help from the pinned runtime',
    keys: ['folder', 'command'],
    needsFolder: () => true,
  },
  {
    name: 'workspai_cli_knowledge',
    label: 'Search versioned Workspai architecture and product knowledge',
    keys: ['query', 'document', 'offset', 'limit', 'maxChars'],
    needsFolder: () => false,
  },
  {
    name: 'workspai_create_capabilities',
    label: 'Inspect Create framework, kit, and module capabilities',
    keys: ['category', 'query', 'kit', 'moduleQuery', 'offset'],
    needsFolder: () => false,
  },
] as const;

function inputRecord(raw: unknown): Input {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Provide an object containing only the documented Workspai tool inputs.');
  }
  return raw as Input;
}

function requiredText(input: Input, key: string, maxLength: number): string {
  const value = input[key];
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > maxLength ||
    /[\0\r\n]/u.test(value)
  ) {
    throw new Error(`${key} must be non-empty text with at most ${maxLength} characters.`);
  }
  return value.trim();
}

function requiredTaskText(input: Input): string {
  const value = input.task;
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 4096 ||
    Buffer.byteLength(value, 'utf8') > 4096 ||
    value.includes('\0')
  ) {
    throw new Error('Task text must be non-empty and at most 4096 UTF-8 bytes.');
  }
  return value;
}

function optionalText(input: Input, key: string, maxLength: number): string | undefined {
  return input[key] === undefined ? undefined : requiredText(input, key, maxLength);
}

function optionalInteger(
  input: Input,
  key: string,
  minimum: number,
  maximum: number
): number | undefined {
  const value = input[key];
  if (value === undefined) {
    return undefined;
  }
  if (!Number.isSafeInteger(value) || Number(value) < minimum || Number(value) > maximum) {
    throw new Error(`${key} must be an integer from ${minimum} to ${maximum}.`);
  }
  return Number(value);
}

function validate(name: string, raw: unknown): Input {
  const input = inputRecord(raw);
  const descriptor = TOOLS.find((tool) => tool.name === name);
  if (!descriptor || Object.keys(input).some((key) => !descriptor.keys.includes(key))) {
    throw new Error(
      'Unknown tool input field. No command execution or source mutation is accepted.'
    );
  }
  optionalText(input, 'folder', 2000);
  optionalText(input, 'project', 2000);

  if (name === 'workspai_graph_search') {
    requiredText(input, 'query', 500);
    optionalInteger(input, 'limit', 1, 50);
    optionalText(input, 'target', 500);
    optionalText(input, 'kind', 500);
    optionalText(input, 'expectedGraphHash', 64);
    if (
      input.operation !== undefined &&
      !['search', 'entities', 'evidence', 'path'].includes(String(input.operation))
    ) {
      throw new Error('Graph operation must be search, entities, evidence, or path.');
    }
    if (input.scope !== undefined && !['workspace', 'project'].includes(String(input.scope))) {
      throw new Error('Graph scope must be workspace or project.');
    }
  } else if (name === 'workspai_agent_context') {
    requiredTaskText(input);
    optionalText(input, 'path', 2000);
    optionalInteger(input, 'limit', 1, 12);
    if (
      input.view !== undefined &&
      !['route', 'full', 'capabilities'].includes(String(input.view))
    ) {
      throw new Error('Task context view must be route, full, or capabilities.');
    }
    optionalInteger(input, 'maxBytes', input.view === 'full' ? 8192 : 1024, 24_576);
  } else if (name === 'workspai_project_lifecycle') {
    requiredText(input, 'path', 2000);
    if (
      input.checks !== undefined &&
      (!Array.isArray(input.checks) ||
        input.checks.length > 3 ||
        input.checks.some(
          (check) =>
            typeof check !== 'string' ||
            !/^(?:(?:make|package-script)\/)?[A-Za-z0-9][A-Za-z0-9:_-]{0,79}$/u.test(check)
        ))
    ) {
      throw new Error('Lifecycle checks must be up to three declared manifest check names.');
    }
  } else if (name === 'workspai_cli_commands') {
    if (input.source !== undefined && !['bundled', 'installed'].includes(String(input.source))) {
      throw new Error('CLI catalog source must be bundled or installed.');
    }
    optionalText(input, 'query', 300);
    optionalInteger(input, 'offset', 0, Number.MAX_SAFE_INTEGER);
    optionalInteger(input, 'limit', 1, 20);
    if (input.includeDetails !== undefined && typeof input.includeDetails !== 'boolean') {
      throw new Error('includeDetails must be a boolean.');
    }
  } else if (name === 'workspai_cli_help') {
    const command = input.command ?? [];
    if (
      !Array.isArray(command) ||
      command.length > 5 ||
      command.some((part) => typeof part !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(part))
    ) {
      throw new Error(
        'CLI help accepts up to five plain command segments; options are not accepted.'
      );
    }
  } else if (name === 'workspai_cli_knowledge') {
    optionalText(input, 'query', 300);
    optionalText(input, 'document', 160);
    optionalInteger(input, 'offset', 0, Number.MAX_SAFE_INTEGER);
    optionalInteger(input, 'limit', 1, 20);
    optionalInteger(input, 'maxChars', 1000, 16_000);
  } else if (name === 'workspai_create_capabilities') {
    optionalText(input, 'query', 2000);
    optionalText(input, 'moduleQuery', 200);
    optionalText(input, 'kit', 120);
    optionalInteger(input, 'offset', 0, Number.MAX_SAFE_INTEGER);
    if (
      input.category !== undefined &&
      ![
        'all',
        'backend',
        'frontend',
        'desktop',
        'agent',
        'gateway',
        'extension',
        'gaming',
      ].includes(String(input.category))
    ) {
      throw new Error('Unsupported Create capability category.');
    }
  }
  return input;
}

function root(input: Input): vscode.WorkspaceFolder {
  if (!vscode.workspace.isTrusted) {
    throw new Error('Trust the workspace before reading Workspai intelligence.');
  }
  const folders = (vscode.workspace.workspaceFolders ?? []).filter(
    (folder) => folder.uri.scheme === 'file'
  );
  const folderInput = typeof input.folder === 'string' ? input.folder : undefined;
  const candidates =
    folderInput === undefined
      ? folders
      : folders.filter(
          (folder) =>
            folder.name === folderInput ||
            path.resolve(folder.uri.fsPath) === path.resolve(String(folderInput))
        );
  if (candidates.length !== 1) {
    throw new Error(
      candidates.length
        ? 'Several folders match. Supply the exact path of one open workspace folder; no scope was selected.'
        : 'Select an open filesystem workspace folder. These tools do not grant access to arbitrary directories.'
    );
  }
  return candidates[0];
}

function boundedText(payload: unknown, limit = 24_000): string {
  const serialized = JSON.stringify(payload);
  if (serialized.length <= limit) {
    return serialized;
  }
  return JSON.stringify({
    ok: false,
    error: 'The structured result exceeded the public tool response budget.',
    resultChars: serialized.length,
    instruction:
      'Narrow the project, query, path, or catalog page and retry; do not infer omitted data.',
  });
}

async function runPinnedCli(command: string[], cwd: string, signal: AbortSignal) {
  return runRapidkitStreaming({
    command,
    cwd,
    timeoutMs: 60_000,
    featureLabel: 'Workspai public model tool',
    abortSignal: signal,
  });
}

function resultText(payload: unknown, name: string, folder?: vscode.WorkspaceFolder): string {
  const envelope =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : { result: payload };
  return boundedText({
    ...envelope,
    source: name,
    ...(folder ? { selectedFolder: folder.name } : {}),
  });
}

/**
 * Read-only Workspai tools for other VS Code chat participants and LM clients.
 * Source changes and CLI commands remain available through the Workspai Assistant's
 * approval-bound internal tools, never through an unguarded public model tool.
 */
export function registerStudioPublicIntelligenceTools(): vscode.Disposable {
  if (!vscode.lm?.registerTool) {
    return { dispose() {} };
  }
  const subscriptions: vscode.Disposable[] = [];
  const readers = studioWorkspaceIntelligenceReaders();
  try {
    for (const descriptor of TOOLS) {
      const tool: vscode.LanguageModelTool<Input> = {
        prepareInvocation(options, token) {
          if (token.isCancellationRequested) {
            throw new Error('Workspai read was cancelled.');
          }
          const input = validate(descriptor.name, options.input);
          const folder = descriptor.needsFolder(input) ? root(input) : undefined;
          return {
            invocationMessage: `${descriptor.label}${folder ? `: ${folder.name}` : ''}`,
          };
        },
        async invoke(options, token) {
          const controller = new AbortController();
          const cancellation = token.onCancellationRequested(() => controller.abort());
          if (token.isCancellationRequested) {
            controller.abort();
          }
          let folder: vscode.WorkspaceFolder | undefined;
          try {
            const input = validate(descriptor.name, options.input);
            folder = descriptor.needsFolder(input) ? root(input) : undefined;
            const output = await waitForStudioLanguageProvider(
              async () => {
                switch (descriptor.name) {
                  case 'workspai_workspace_inventory': {
                    const inventory = await inspectStudioWorkspaceInventory(folder!.uri.fsPath);
                    return {
                      ok: inventory.availability.status === 'available',
                      result: inventory,
                      instruction:
                        'Ownership and inventory are metadata evidence, not source inspection or a completion claim. Unmanaged projects remain usable with other source and language tools.',
                    };
                  }
                  case 'workspai_graph_search': {
                    const graph = await readers.graphSearch({
                      workspacePath: folder!.uri.fsPath,
                      query: String(input.query),
                      operation:
                        (input.operation as
                          | 'search'
                          | 'entities'
                          | 'evidence'
                          | 'path'
                          | undefined) ?? 'search',
                      project: typeof input.project === 'string' ? input.project : undefined,
                      target: typeof input.target === 'string' ? input.target : undefined,
                      kind: typeof input.kind === 'string' ? input.kind : undefined,
                      scope: input.scope as 'workspace' | 'project' | undefined,
                      expectedGraphHash:
                        typeof input.expectedGraphHash === 'string'
                          ? input.expectedGraphHash
                          : undefined,
                      limit: typeof input.limit === 'number' ? input.limit : 8,
                      signal: controller.signal,
                    });
                    const body =
                      graph.output && typeof graph.output === 'object'
                        ? (graph.output as Record<string, unknown>)
                        : {};
                    const projection = projectStudioGraphObservation(
                      body.result && typeof body.result === 'object'
                        ? (body.result as Record<string, unknown>)
                        : {},
                      12_000
                    );
                    return {
                      ...graph,
                      output: {
                        ...body,
                        result: projection.result,
                        extensionProjection: projection.projection,
                        instruction:
                          'Graph is revision-bound derived evidence, not exhaustive source inspection. Follow proof locators and inspect current source; missing relationships are not proof of independence. Other tools remain available if Graph is unavailable.',
                      },
                    };
                  }
                  case 'workspai_agent_context':
                    return readers.prepareTaskContext({
                      workspacePath: folder!.uri.fsPath,
                      project: typeof input.project === 'string' ? input.project : undefined,
                      task: String(input.task),
                      path: typeof input.path === 'string' ? input.path : undefined,
                      view: input.view as 'route' | 'full' | 'capabilities' | undefined,
                      limit: typeof input.limit === 'number' ? input.limit : undefined,
                      maxBytes: typeof input.maxBytes === 'number' ? input.maxBytes : undefined,
                      signal: controller.signal,
                    });
                  case 'workspai_project_agent_entry':
                    return readers.inspectProjectAgentEntry({
                      workspacePath: folder!.uri.fsPath,
                      project: typeof input.project === 'string' ? input.project : undefined,
                      signal: controller.signal,
                    });
                  case 'workspai_project_commands':
                    return readers.inspectProjectCommands({
                      workspacePath: folder!.uri.fsPath,
                      project: typeof input.project === 'string' ? input.project : undefined,
                      signal: controller.signal,
                    });
                  case 'workspai_project_lifecycle':
                    return readers.planProjectLifecycle({
                      workspacePath: folder!.uri.fsPath,
                      project: typeof input.project === 'string' ? input.project : undefined,
                      path: String(input.path),
                      checks: Array.isArray(input.checks) ? (input.checks as string[]) : undefined,
                      signal: controller.signal,
                    });
                  case 'workspai_cli_commands': {
                    const query = typeof input.query === 'string' ? input.query : undefined;
                    const offset = typeof input.offset === 'number' ? input.offset : undefined;
                    const limit = typeof input.limit === 'number' ? input.limit : 12;
                    const includeDetails = input.includeDetails === true;
                    if (input.source === 'bundled') {
                      return {
                        ok: true,
                        output: buildStudioCliCatalog({ query, offset, limit, includeDetails }),
                      };
                    }
                    const cli = await runPinnedCli(
                      ['commands', '--json'],
                      folder!.uri.fsPath,
                      controller.signal
                    );
                    if (cli.failed || cli.exitCode !== 0 || !cli.result) {
                      return {
                        ok: false,
                        error:
                          cli.stderr ||
                          'Pinned Workspai CLI inventory is unavailable; request source=bundled for offline documentation.',
                      };
                    }
                    return {
                      ok: true,
                      output: buildStudioCliCatalog({
                        query,
                        offset,
                        limit,
                        includeDetails,
                        installed: cli.result,
                      }),
                    };
                  }
                  case 'workspai_cli_help': {
                    const command = Array.isArray(input.command) ? (input.command as string[]) : [];
                    const cli = await runPinnedCli(
                      [...command, '--help'],
                      folder!.uri.fsPath,
                      controller.signal
                    );
                    const text = cli.stdout.slice(0, 16_000);
                    return {
                      ok: !cli.failed && cli.exitCode === 0,
                      source: 'installed-pinned-workspai-cli',
                      command: ['wspai', ...command, '--help'],
                      exitCode: cli.exitCode,
                      text,
                      truncated: cli.stdout.length > text.length,
                      ...(cli.failed ? { error: cli.stderr || 'CLI help failed.' } : {}),
                    };
                  }
                  case 'workspai_cli_knowledge':
                    return {
                      ok: true,
                      output: buildStudioWorkspaiKnowledge({
                        query: typeof input.query === 'string' ? input.query : undefined,
                        document: typeof input.document === 'string' ? input.document : undefined,
                        offset: typeof input.offset === 'number' ? input.offset : undefined,
                        limit: typeof input.limit === 'number' ? input.limit : undefined,
                        maxChars: typeof input.maxChars === 'number' ? input.maxChars : undefined,
                      }),
                    };
                  case 'workspai_create_capabilities': {
                    const architecture = buildStudioWorkspaiArchitecture(
                      typeof input.query === 'string' ? input.query : ''
                    );
                    const category = typeof input.category === 'string' ? input.category : 'all';
                    const kits = architecture.kits.filter(
                      (kit) => category === 'all' || kit.category === category
                    );
                    const moduleCatalog =
                      typeof input.kit === 'string'
                        ? inspectCreateModuleCatalog({
                            kit: input.kit,
                            query:
                              typeof input.moduleQuery === 'string' ? input.moduleQuery : undefined,
                            offset: typeof input.offset === 'number' ? input.offset : undefined,
                          })
                        : undefined;
                    return {
                      ok: true,
                      output: {
                        source: architecture.source,
                        version: architecture.version,
                        category,
                        kits,
                        ownership: architecture.ownership,
                        profiles: architecture.profiles,
                        ...(moduleCatalog ? { moduleCatalog } : {}),
                        authority: 'planning-only',
                        instruction:
                          'This is the bounded Create catalog, not proof of installed local generators. Use only returned kit identifiers; a Create model may propose a plan, while the extension controller performs changes only after explicit user approval.',
                      },
                    };
                  }
                  default:
                    return { ok: false, error: 'Unknown Workspai public tool.' };
                }
              },
              controller.signal,
              60_000
            );
            if (controller.signal.aborted || !vscode.workspace.isTrusted) {
              throw new Error('Workspai read was cancelled or workspace trust changed.');
            }
            if (folder && root(input).uri.toString() !== folder.uri.toString()) {
              throw new Error('The open-folder scope changed during the Workspai read.');
            }
            return new vscode.LanguageModelToolResult([
              new vscode.LanguageModelTextPart(resultText(output, descriptor.name, folder)),
            ]);
          } catch (error) {
            return new vscode.LanguageModelToolResult([
              new vscode.LanguageModelTextPart(
                boundedText({
                  ok: false,
                  source: descriptor.name,
                  ...(folder ? { selectedFolder: folder.name } : {}),
                  error: error instanceof Error ? error.message : String(error),
                  instruction:
                    'No source mutation, onboarding, or command execution was performed. Resolve the exact open-folder/project scope or continue with other available tools.',
                })
              ),
            ]);
          } finally {
            controller.abort();
            cancellation.dispose();
          }
        },
      };
      subscriptions.push(vscode.lm.registerTool(descriptor.name, tool));
    }
    return {
      dispose() {
        subscriptions.forEach((subscription) => subscription.dispose());
      },
    };
  } catch (error) {
    subscriptions.forEach((subscription) => subscription.dispose());
    throw error;
  }
}
