import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { run } from '../utils/exec.js';
import type * as vscode from 'vscode';
import {
  ASSISTANT_RECORD_ID,
  assistantObject,
  assistantRelativePath,
  canonicalAssistantDestination,
  readAssistantRecord,
  writeAssistantRecord,
} from './assistantFeatureStorage.js';

export interface AssistantWorktree {
  schemaVersion: 1;
  id: string;
  title: string;
  repository: string;
  commonDir: string;
  projectRelativePath: string;
  commit: string;
  createdAt: string;
}

export async function resolveOpenedAssistantWorktree(
  context: vscode.ExtensionContext | undefined,
  folders: readonly vscode.WorkspaceFolder[] | undefined
): Promise<string | undefined> {
  const storage = context?.globalStorageUri?.fsPath;
  if (!storage || !folders?.length) {
    return undefined;
  }
  const worktrees = new AssistantGitWorktrees(path.join(storage, 'assistant-worktrees'));
  const opened = await Promise.all(
    folders
      .filter((folder) => folder.uri.scheme === 'file')
      .map((folder) => worktrees.openedPath(folder.uri.fsPath))
  );
  const worktree = opened.find(Boolean);
  if (worktree && folders.length !== 1) {
    throw new Error(
      'Open the Assistant worktree by itself to keep the session on its own checkout.'
    );
  }
  return worktree;
}

function parseRecord(value: unknown): AssistantWorktree | undefined {
  const entry = assistantObject(value);
  if (
    entry.schemaVersion !== 1 ||
    typeof entry.id !== 'string' ||
    !ASSISTANT_RECORD_ID.test(entry.id) ||
    typeof entry.title !== 'string' ||
    typeof entry.repository !== 'string' ||
    !path.isAbsolute(entry.repository) ||
    typeof entry.commonDir !== 'string' ||
    !path.isAbsolute(entry.commonDir) ||
    typeof entry.projectRelativePath !== 'string' ||
    path.isAbsolute(entry.projectRelativePath) ||
    assistantRelativePath(
      entry.repository,
      path.resolve(entry.repository, entry.projectRelativePath)
    ) === undefined ||
    typeof entry.commit !== 'string' ||
    !/^[0-9a-f]{40,64}$/.test(entry.commit) ||
    typeof entry.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(entry.createdAt))
  ) {
    return undefined;
  }
  return entry as unknown as AssistantWorktree;
}

export class AssistantGitWorktrees {
  constructor(private readonly root: string) {}

  private async git(cwd: string, args: string[]): Promise<string> {
    const hooks = path.join(this.root, 'empty-hooks');
    if (args[0] === 'worktree') {
      await fs.mkdir(hooks, { recursive: true, mode: 0o700 });
    }
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))
    );
    const result = await run('git', ['-c', `core.hooksPath=${hooks}`, ...args], {
      cwd,
      env,
      extendEnv: false,
      timeout: 45_000,
      maxBuffer: 1024 * 1024,
      shell: false,
    });
    if (result.exitCode !== 0) {
      throw new Error(
        result.stderr.trim().slice(0, 400) || 'Git could not complete this worktree operation.'
      );
    }
    return result.stdout.trimEnd();
  }

  private directory(id: string) {
    return path.join(this.root, 'trees', id);
  }

  async list(): Promise<AssistantWorktree[]> {
    const entries = await fs
      .readdir(path.join(this.root, 'records'))
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') {
          throw error;
        }
        return [];
      });
    const records = await Promise.all(
      entries
        .filter((name) => ASSISTANT_RECORD_ID.test(name.slice(0, -5)) && name.endsWith('.json'))
        .map(async (name) => {
          const record = parseRecord(
            await readAssistantRecord(path.join(this.root, 'records', name)).catch(() => undefined)
          );
          return record?.id === name.slice(0, -5) ? record : undefined;
        })
    );
    return records
      .filter((entry): entry is AssistantWorktree => Boolean(entry))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async openedPath(folder: string): Promise<string | undefined> {
    const relative = assistantRelativePath(path.join(this.root, 'trees'), folder);
    const id = relative?.split(path.sep)[0];
    if (!id || !ASSISTANT_RECORD_ID.test(id)) {
      return undefined;
    }
    const record = parseRecord(
      await readAssistantRecord(path.join(this.root, 'records', `${id}.json`))
    );
    if (record?.id !== id) {
      throw new Error('This Assistant worktree has no valid local record.');
    }
    const project = await this.openPath(record);
    const open = await fs.realpath(folder);
    if (assistantRelativePath(project, open) === undefined) {
      throw new Error('Open the recorded project folder to continue this Assistant worktree.');
    }
    return open;
  }

  async create(source: string, title: string): Promise<AssistantWorktree> {
    const selected = await fs.realpath(source);
    const repository = await fs.realpath(
      await this.git(selected, ['rev-parse', '--show-toplevel'])
    );
    if (
      assistantRelativePath(repository, await canonicalAssistantDestination(this.root)) !==
      undefined
    ) {
      throw new Error('Private worktree storage must be outside the source repository.');
    }
    const projectRelativePath = assistantRelativePath(repository, selected);
    if (projectRelativePath === undefined) {
      throw new Error('The selected project is outside its Git repository.');
    }
    const [commonDir, commit] = await Promise.all([
      this.git(repository, ['rev-parse', '--path-format=absolute', '--git-common-dir']).then(
        (result) => fs.realpath(result)
      ),
      this.git(repository, ['rev-parse', '--verify', 'HEAD^{commit}']),
    ]);
    const id = randomUUID();
    const record = {
      schemaVersion: 1 as const,
      id,
      title: title.trim().slice(0, 100) || path.basename(selected),
      repository,
      commonDir,
      projectRelativePath,
      commit,
      createdAt: new Date().toISOString(),
    };
    const destination = this.directory(id);
    await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
    const recordPath = path.join(this.root, 'records', `${id}.json`);
    await writeAssistantRecord(recordPath, record);
    try {
      await this.git(repository, [
        'worktree',
        'add',
        '-b',
        `workspai/session-${id}`,
        '--',
        destination,
        commit,
      ]);
    } catch (error) {
      const missing = await fs.lstat(destination).then(
        () => false,
        (failure: NodeJS.ErrnoException) => failure.code === 'ENOENT'
      );
      if (missing) {
        await fs.unlink(recordPath).catch(() => undefined);
      }
      throw error;
    }
    await this.openPath(record);
    return record;
  }

  async openPath(record: AssistantWorktree): Promise<string> {
    if (!parseRecord(record)) {
      throw new Error('Invalid Workspai worktree record.');
    }
    const expected = this.directory(record.id);
    const parent = await fs.realpath(path.dirname(expected));
    const directory = await fs.realpath(expected);
    if (directory !== path.join(parent, record.id)) {
      throw new Error('The worktree directory moved or was replaced.');
    }
    const [root, commonDir] = await Promise.all([
      this.git(directory, ['rev-parse', '--show-toplevel']).then((result) => fs.realpath(result)),
      this.git(directory, ['rev-parse', '--path-format=absolute', '--git-common-dir']).then(
        (result) => fs.realpath(result)
      ),
    ]);
    if (root !== directory || commonDir !== record.commonDir) {
      throw new Error('Git no longer recognizes this directory as the recorded worktree.');
    }
    const project = await fs.realpath(path.join(directory, record.projectRelativePath));
    if (
      assistantRelativePath(directory, project) === undefined ||
      !(await fs.stat(project)).isDirectory()
    ) {
      throw new Error('The selected project directory is missing from this worktree.');
    }
    return project;
  }
}
