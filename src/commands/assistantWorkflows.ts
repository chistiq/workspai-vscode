import * as vscode from 'vscode';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AssistantGitWorktrees } from '../core/assistantGitWorktrees.js';
import {
  ASSISTANT_AUTOMATION_PERIODS,
  AssistantAutomations,
  type AssistantAutomation,
} from '../core/assistantAutomations.js';
import {
  ASSISTANT_PROFILE_SELECTION,
  listAssistantCustomizations,
} from '../core/assistantSkills.js';
import {
  captureAssistantTest,
  exactTestExplorerId,
  rememberAssistantTest,
} from '../core/assistantTestFailure.js';
import {
  assistantObject,
  assistantRelativePath,
  readAssistantRecord,
} from '../core/assistantFeatureStorage.js';

async function pickFolder(title: string): Promise<vscode.WorkspaceFolder | undefined> {
  const active = vscode.window.activeTextEditor?.document.uri;
  const folders = (vscode.workspace.workspaceFolders ?? []).filter(
    (folder) => folder.uri.scheme === 'file'
  );
  if (folders.length === 1) {
    return folders[0];
  }
  if (!folders.length) {
    throw new Error('Open a filesystem workspace first.');
  }
  const current = active ? vscode.workspace.getWorkspaceFolder(active)?.uri.toString() : undefined;
  return (
    await vscode.window.showQuickPick(
      folders.map((folder) => ({
        label: folder.name,
        description: folder.uri.fsPath,
        picked: folder.uri.toString() === current,
        folder,
      })),
      { title }
    )
  )?.folder;
}

function requireTrust() {
  if (!vscode.workspace.isTrusted) {
    throw new Error('Trust this workspace before running Assistant workflows.');
  }
}

async function isOpenedManagedWorkspace(root: string, scope?: string) {
  if (!vscode.workspace.isTrusted) {
    return false;
  }
  const open = await Promise.all(
    (vscode.workspace.workspaceFolders ?? [])
      .filter((folder) => folder.uri.scheme === 'file')
      .map((folder) => fs.realpath(folder.uri.fsPath).catch(() => undefined))
  );
  if (!open.includes(root)) {
    return false;
  }
  const contract = await workspaceContract(root);
  return Boolean(
    contract &&
    (!scope ||
      contract.projects.some((project) => {
        const slug = assistantObject(project).slug;
        return typeof slug === 'string' && `project:${slug}` === scope;
      }))
  );
}

async function workspaceContract(root: string) {
  const expected = path.join(root, '.workspai', 'workspace.contract.json');
  if ((await fs.realpath(expected).catch(() => undefined)) !== expected) {
    return undefined;
  }
  const contract = assistantObject(
    await readAssistantRecord(expected, 1024 * 1024).catch(() => undefined)
  );
  return contract.schemaVersion === 1 &&
    contract.kind === 'rapidkit.workspace.contract' &&
    Array.isArray(contract.projects)
    ? { projects: contract.projects }
    : undefined;
}

function testInputUri(input: unknown): vscode.Uri | undefined {
  const data = assistantObject(input);
  const item = assistantObject(data.test ?? input) as Partial<vscode.TestItem>;
  const message = assistantObject(data.message) as Partial<vscode.TestMessage>;
  return item.uri ?? message.location?.uri;
}

async function registeredTestProject(folder: string, testFile: string) {
  const [root, source] = await Promise.all([fs.realpath(folder), fs.realpath(testFile)]);
  const contract = await workspaceContract(root);
  if (!Array.isArray(contract?.projects)) {
    return undefined;
  }
  const candidates = new Set<string>();
  for (const project of contract.projects.map(assistantObject)) {
    const locator = project.externalPath ?? project.relativePath;
    if (typeof locator !== 'string') {
      continue;
    }
    const expected = path.resolve(root, locator);
    if (!assistantRelativePath(root, expected) || !assistantRelativePath(expected, source)) {
      continue;
    }
    const candidate = await fs.realpath(expected).catch(() => undefined);
    if (
      candidate &&
      assistantRelativePath(root, candidate) &&
      assistantRelativePath(candidate, source)
    ) {
      candidates.add(candidate);
    }
  }
  return [...candidates].reduce<string | undefined>(
    (closest, candidate) => (!closest || candidate.length > closest.length ? candidate : closest),
    undefined
  );
}

async function automationMenu(store: AssistantAutomations, channel: vscode.OutputChannel) {
  const jobs = await store.list();
  const pick = await vscode.window.showQuickPick(
    [
      { label: 'Schedule workspace verification…', job: undefined },
      ...jobs.map((job) => ({
        label: `${path.basename(job.workspace.realPath)} · ${job.scope ?? 'workspace'}`,
        description: `${job.period} · ${job.enabled ? 'enabled' : 'paused'}`,
        detail: job.workspace.realPath,
        job,
      })),
    ],
    { title: 'Workspai Automations' }
  );
  if (!pick) {
    return;
  }
  const job = pick.job;
  if (!job) {
    const folder = await pickFolder('Choose the Workspai workspace to verify');
    if (!folder) {
      return;
    }
    const frequency = await vscode.window.showQuickPick(
      [
        { label: 'Every 24 hours', period: 'daily' as const },
        { label: 'Every 7 days', period: 'weekly' as const },
      ],
      { title: 'How often should Workspai verify this workspace?' }
    );
    if (!frequency) {
      return;
    }
    const root = await fs.realpath(folder.uri.fsPath);
    const contract = await workspaceContract(root);
    if (!contract) {
      throw new Error('Open a Workspai workspace with a readable workspace contract.');
    }
    const { period } = frequency;
    const projects = contract.projects
      .map((project) => assistantObject(project).slug)
      .filter((slug): slug is string => typeof slug === 'string' && Boolean(slug.trim()));
    const scopes = [
      { label: 'Entire workspace', scope: undefined },
      ...[...new Set(projects)].map((slug) => ({
        label: `Project ${slug}`,
        scope: `project:${slug}`,
      })),
    ];
    const scope =
      scopes.length === 1
        ? scopes[0]
        : await vscode.window.showQuickPick(scopes, { title: 'Verification scope' });
    if (!scope) {
      return;
    }
    const confirmed = await vscode.window.showInformationMessage(
      `Schedule strict verification for ${scope.label.toLowerCase()}? Workspai evaluates the workspace evidence ${frequency.label.toLowerCase()} while this trusted workspace is open in VS Code.`,
      { modal: true, detail: folder.uri.fsPath },
      'Schedule verification'
    );
    if (confirmed === 'Schedule verification') {
      const definition = await store.create(folder.uri.fsPath, period, scope.scope);
      void vscode.window.showInformationMessage(
        `Verification scheduled. First run is ${new Date(definition.anchor + ASSISTANT_AUTOMATION_PERIODS[period]).toLocaleString()}.`
      );
    }
    return;
  }
  const action = await vscode.window.showQuickPick(
    ['View run history', 'Run now', job.enabled ? 'Pause' : 'Resume', 'Recover interrupted run'],
    { title: pick.label }
  );
  if (action === 'Run now') {
    const run = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Running Workspai workspace verification',
      },
      () => store.runNow(job.id)
    );
    void vscode.window.showInformationMessage(run.summary);
  } else if (action === 'View run history') {
    await showHistory(store, channel, job);
  } else if (action === 'Pause' || action === 'Resume') {
    await store.setEnabled(job.id, action === 'Resume');
  } else if (action === 'Recover interrupted run') {
    await store.recover(job.id);
    await showHistory(store, channel, job);
  }
}

async function showHistory(
  store: AssistantAutomations,
  channel: vscode.OutputChannel,
  job: AssistantAutomation
) {
  channel.clear();
  channel.appendLine(`${job.workspace.realPath} · ${job.scope ?? 'workspace'} · ${job.period}`);
  const history = await store.history(job.id);
  if (!history.length) {
    channel.appendLine('No verification runs have been recorded.');
  }
  for (const run of history) {
    channel.appendLine(
      `${run.startedAt} · ${run.trigger} · ${run.status}${run.exitCode !== undefined ? ` · exit ${run.exitCode}` : ''}`
    );
    channel.appendLine(run.summary);
  }
  channel.show(true);
  if (!history.length || !(await isOpenedManagedWorkspace(job.workspace.realPath))) {
    return;
  }
  const receipt = await vscode.window.showQuickPick(
    history.map((run) => ({
      label: `${run.status} · ${new Date(run.startedAt).toLocaleString()}`,
      description: run.trigger,
      detail: run.summary,
      run,
    })),
    { title: 'Select a saved verification run to review in Assistant' }
  );
  if (!receipt || !(await isOpenedManagedWorkspace(job.workspace.realPath))) {
    return;
  }
  const { run } = receipt;
  await vscode.commands.executeCommand('workspai.openWorkspaceAdvisor', {
    workspace: { name: path.basename(job.workspace.realPath), path: job.workspace.realPath },
    initialQuestion: [
      `Review this saved Workspai verification result for ${job.scope ?? 'the workspace'}.`,
      `Started: ${run.startedAt}. Trigger: ${run.trigger}. Recorded status: ${run.status}.`,
      ...(run.exitCode === undefined ? [] : [`Exit code: ${run.exitCode}.`]),
      'Explain what the receipt establishes and which evidence should be checked next. Keep this review read-only.',
    ].join(' '),
    source: 'automation',
    trigger: 'review-verification-run',
  });
}

export function registerAssistantWorkflows(context: vscode.ExtensionContext): vscode.Disposable[] {
  const storage = context.globalStorageUri.fsPath;
  const testStorage = context.storageUri?.fsPath ?? storage;
  const worktrees = new AssistantGitWorktrees(path.join(storage, 'assistant-worktrees'));
  const automations = new AssistantAutomations(
    path.join(storage, 'assistant-automations'),
    isOpenedManagedWorkspace
  );
  const historyChannel = vscode.window.createOutputChannel('Workspai Automations');
  automations.start((message) => historyChannel.appendLine(message));
  const withTrust = (operation: (input?: unknown) => Promise<void>) => async (input?: unknown) => {
    try {
      requireTrust();
      await operation(input);
    } catch (error) {
      void vscode.window.showWarningMessage(
        error instanceof Error ? error.message : 'Workspai could not run this workflow.'
      );
    }
  };

  return [
    historyChannel,
    automations,
    vscode.commands.registerCommand(
      'workspai.assistant.fixTestFailure',
      withTrust(async (input) => {
        const uri = testInputUri(input);
        const folder =
          uri?.scheme === 'file' ? vscode.workspace.getWorkspaceFolder(uri) : undefined;
        if (!uri || !folder) {
          throw new Error('Choose a test inside an open workspace.');
        }
        const project = await registeredTestProject(folder.uri.fsPath, uri.fsPath);
        const test = await captureAssistantTest(input, folder.uri.fsPath, project);
        await rememberAssistantTest(testStorage, test);
        await vscode.commands.executeCommand('workspai.openIncidentStudio', {
          workspace: { name: folder.name, path: test.openedFolder ?? test.workspace },
          ...(test.openedFolder
            ? {
                project: {
                  name: path.basename(test.workspace),
                  path: test.workspace,
                  workspacePath: test.openedFolder,
                },
              }
            : {}),
          initialTask:
            'Fix the selected test failure. Inspect its attached evidence, make the smallest causal change, and rerun the selected test.',
          composerHandoff: 'prefill',
          source: 'testing',
          trigger: 'fix-test-failure',
          editorIssue: {
            filePath: path.join(test.workspace, test.file),
            fileName: test.file,
            diagnosticSignature: test.id,
            source: 'testing',
            trigger: 'fix-test-failure',
          },
        });
      })
    ),
    vscode.commands.registerCommand(
      'workspai.assistant.rerunTestItem',
      withTrust(async (input) => {
        const uri = testInputUri(input);
        const folder =
          uri?.scheme === 'file' ? vscode.workspace.getWorkspaceFolder(uri) : undefined;
        if (!uri || !folder) {
          throw new Error('Choose a test inside an open workspace.');
        }
        const test = await captureAssistantTest(input, folder.uri.fsPath);
        const commands = await vscode.commands.getCommands();
        if (
          !commands.includes('vscode.testing.getTestsInFile') ||
          !commands.includes('vscode.runTestsById')
        ) {
          throw new Error(
            'This VS Code version exposes the test runner through Test Explorer. Use Run Test on the selected item.'
          );
        }
        const id = exactTestExplorerId(
          test,
          await vscode.commands.executeCommand('vscode.testing.getTestsInFile', uri)
        );
        if (!id) {
          throw new Error(
            'VS Code could not identify exactly one matching test. Select the test directly in Test Explorer.'
          );
        }
        await vscode.commands.executeCommand('vscode.runTestsById', 2, id);
      })
    ),
    vscode.commands.registerCommand(
      'workspai.assistant.selectProfile',
      withTrust(async () => {
        const folder = await pickFolder('Choose a workspace for the Assistant profile');
        if (!folder) {
          return;
        }
        const workspace = await fs.realpath(folder.uri.fsPath);
        const selected = await vscode.commands.executeCommand<{ path?: string } | undefined>(
          'workspai.getSelectedProject'
        );
        const project = selected?.path
          ? await fs.realpath(selected.path).catch(() => undefined)
          : undefined;
        const boundedProject =
          project && assistantRelativePath(workspace, project) !== undefined ? project : undefined;
        const root = boundedProject ?? workspace;
        const profiles = await listAssistantCustomizations({
          workspace,
          project: boundedProject,
          profilesOnly: true,
        });
        const choice = await vscode.window.showQuickPick(
          [
            {
              label: 'Default Assistant',
              description: 'Clear the active profile',
              profile: undefined,
            },
            ...profiles.map((profile) => ({
              label: profile.title,
              description: profile.id,
              detail: profile.description,
              profile,
            })),
          ],
          { title: 'Select Assistant Profile', placeHolder: root }
        );
        if (choice?.profile) {
          const profile = choice.profile;
          const consent = await vscode.window.showInformationMessage(
            `Use Assistant profile ${profile.title}?`,
            {
              modal: true,
              detail: `${profile.id}\n${profile.tools ? `Requested tools: ${profile.tools.join(', ') || 'none'}` : 'Uses the default tools for the Assistant mode.'}\n${profile.description}`,
            },
            'Use profile'
          );
          if (consent === 'Use profile') {
            await context.workspaceState.update(ASSISTANT_PROFILE_SELECTION, {
              root: profile.id.startsWith('project:') ? root : workspace,
              id: profile.id,
              hash: profile.hash,
            });
          }
        } else if (choice) {
          await context.workspaceState.update(ASSISTANT_PROFILE_SELECTION, undefined);
        }
      })
    ),
    vscode.commands.registerCommand(
      'workspai.assistant.manageWorktrees',
      withTrust(async () => {
        const records = await worktrees.list();
        const selection = await vscode.window.showQuickPick(
          [
            { label: 'New independent Assistant worktree…', record: undefined },
            ...records.map((record) => ({
              label: record.title,
              description: record.repository,
              detail: `${record.commit.slice(0, 9)} · ${new Date(record.createdAt).toLocaleString()}`,
              record,
            })),
          ],
          { title: 'Assistant Worktree Sessions' }
        );
        if (!selection) {
          return;
        }
        let record = selection.record;
        if (!record) {
          const folder = await pickFolder('Choose the source project');
          if (!folder) {
            return;
          }
          const title = await vscode.window.showInputBox({
            title: 'Name this Assistant worktree',
            value: folder.name,
            prompt:
              'The new branch starts from committed HEAD. Current working changes stay in this window.',
            validateInput: (text) =>
              text.trim() && text.trim().length <= 100 ? undefined : 'Enter a short session name.',
          });
          if (!title) {
            return;
          }
          record = await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: 'Creating an independent Git worktree',
            },
            () => worktrees.create(folder.uri.fsPath, title)
          );
        }
        const directory = await worktrees.openPath(record);
        await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(directory), {
          forceNewWindow: true,
        });
      })
    ),
    vscode.commands.registerCommand(
      'workspai.assistant.manageAutomations',
      withTrust(() => automationMenu(automations, historyChannel))
    ),
  ];
}
