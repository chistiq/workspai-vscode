import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ASSISTANT_AUTOMATION_PERIODS,
  AssistantAutomations,
} from '../core/assistantAutomations.js';
import { AssistantGitWorktrees } from '../core/assistantGitWorktrees.js';
import {
  applySelectedAssistantProfile,
  listAssistantCustomizations,
} from '../core/assistantSkills.js';
import {
  assistantTestTools,
  captureAssistantTest,
  exactTestExplorerId,
  hasExactNodeTestPass,
  hasExactVitestPass,
  readAssistantTest,
  rememberAssistantTest,
} from '../core/assistantTestFailure.js';
import { StudioAgentToolRegistry } from '../core/studioAgentToolRegistry.js';

const exec = promisify(execFile);
vi.mock('vscode', () => ({}));

let tmp: string;

beforeEach(async () => {
  tmp = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), 'workspai-assistant-workflows-'))
  );
});

afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true, maxRetries: 3 });
});

async function put(relative: string, value: string) {
  const file = path.join(tmp, relative);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, value);
  return file;
}

describe('Assistant Test Explorer handoff', () => {
  it('keeps test identity separate from assertion payload and requires one exact leaf', async () => {
    const file = await put('app/check.test.mjs', "import { test } from 'node:test';");
    const test = await captureAssistantTest(
      {
        test: { id: 'check', label: 'some [case]', uri: { scheme: 'file', fsPath: file } },
        message: { message: 'Expected one result' },
      },
      path.dirname(file)
    );
    await rememberAssistantTest(path.join(tmp, 'state'), test);
    await expect(readAssistantTest(path.join(tmp, 'state'), test.id)).resolves.toEqual(test);
    expect(test).toMatchObject({
      file: 'check.test.mjs',
      failure: 'Expected one result',
      engine: 'node',
    });
    expect(exactTestExplorerId(test, [['controller', 'suite', 'check']])).toBe(
      ['controller', 'suite', 'check'].join('\u0000')
    );
    expect(
      exactTestExplorerId(test, [
        ['one', 'check'],
        ['two', 'check'],
      ])
    ).toBeUndefined();
    expect(
      exactTestExplorerId(test, [
        ['one', 'check'],
        ['one', 'check', 'child'],
      ])
    ).toBeUndefined();
    await expect(
      captureAssistantTest(
        { id: 'bad', label: 'Outside', uri: { scheme: 'file', fsPath: file } },
        path.join(tmp, 'state')
      )
    ).rejects.toThrow('outside the open workspace');
  });

  it('executes and verifies a focused literal Node test through the real command transaction', async () => {
    const file = await put(
      'app/check.test.mjs',
      [
        "import { test } from 'node:test';",
        "test('a [literal] named case', () => {});",
        "test('unrelated case', () => { throw new Error('must never run'); });",
      ].join('\n')
    );
    const workspacePath = path.dirname(file);
    const test = await captureAssistantTest(
      {
        id: 'case',
        label: 'a [literal] named case',
        uri: { scheme: 'file', fsPath: file },
      },
      workspacePath
    );
    const tool = assistantTestTools(test)[1];
    const context = {
      workspacePath,
      signal: new AbortController().signal,
      requestId: 'request',
      sessionId: 'session',
    } as Parameters<typeof tool.execute>[1];
    const authorization = await tool.authorize?.({}, context);
    expect(authorization).toMatchObject({
      risk: 'guarded-write',
      requiresUserApproval: true,
      approval: { execution: 'once', scope: 'project', cwd: workspacePath },
    });
    await expect(tool.execute({}, context)).resolves.toMatchObject({ ok: false });
    const result = await tool.execute(
      {},
      {
        ...context,
        approval: {
          fingerprint: authorization!.approval!.fingerprint,
          approvedBy: 'fixture',
          approvedAt: new Date().toISOString(),
          execution: 'once',
        },
      }
    );
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result).toMatchObject({
      ok: true,
      output: { selectedTest: { id: test.id, status: 'passed' } },
    });
    expect(hasExactNodeTestPass('ok 1 - case # SKIP\n# pass 1\n# fail 0', 'case')).toBe(false);
    expect(hasExactNodeTestPass('ok 1 - case\n# pass 2\n# fail 0', 'case')).toBe(false);
  });

  it('rejects a green exit with zero matching Vitest assertions or a different test file', async () => {
    const file = await put('app/sample.test.ts', '');
    const test = {
      workspace: path.dirname(file),
      file: path.basename(file),
      label: 'selected case',
      declarationLine: 24,
    };
    const report = (name: string, actual = 'passed', line = 24) =>
      JSON.stringify({
        success: true,
        numPassedTests: 1,
        numFailedTests: 0,
        testResults: [
          {
            name,
            assertionResults: [
              { title: test.label, status: actual, location: { line } },
              { title: 'other case', status: 'skipped' },
            ],
          },
        ],
      });
    expect(hasExactVitestPass(report(file), test)).toBe(true);
    expect(hasExactVitestPass(report(file, 'skipped'), test)).toBe(false);
    expect(hasExactVitestPass(report(file, 'passed', 28), test)).toBe(false);
    expect(hasExactVitestPass(report(path.join(tmp, 'different.test.ts')), test)).toBe(false);
  });
});

describe('Assistant workspace scope', () => {
  it('resolves indexed skills from the registered project slug and excludes sibling guidance', async () => {
    const workspace = path.join(tmp, 'workspace');
    const project = path.join(workspace, 'checked-out-folder');
    await fs.mkdir(project, { recursive: true });
    await put(
      'workspace/.workspai/workspace.contract.json',
      JSON.stringify({
        schemaVersion: 1,
        kind: 'rapidkit.workspace.contract',
        projects: [{ slug: 'api-service', relativePath: 'checked-out-folder' }],
      })
    );
    const skills = ['api-service', 'worker-service'].map((slug) => ({
      skillId: slug,
      path: `.workspai/skills/${slug}.md`,
      schemaVersion: 'skill.v1',
      title: slug,
    }));
    await put(
      'workspace/.workspai/reports/workspace-skills-index.json',
      JSON.stringify({
        schemaVersion: 'workspace-skills-index.v1',
        generatedAt: new Date().toISOString(),
        inputsHash: '12345678',
        skills,
        selection: {
          generatedCount: skills.length,
          suppressedCount: 0,
          decisions: skills.map((skill) => ({
            skillId: skill.skillId,
            title: skill.title,
            status: 'generated',
            confidence: 'high',
            reasons: [],
            signals: [],
            scopedProjects: [skill.skillId],
          })),
        },
      })
    );
    for (const skill of skills) {
      await put(`workspace/${skill.path}`, `Read guidance for ${skill.skillId}.`);
    }
    const scoped = await listAssistantCustomizations({ workspace, project, skillsOnly: true });
    expect(scoped.map(({ title }) => title)).toEqual(['api-service']);
    await expect(listAssistantCustomizations({ workspace, skillsOnly: true })).resolves.toEqual([]);
  });

  it('loads project skills independently and invalidates a changed approved profile', async () => {
    const profilePath = 'workspace/.github/agents/reviewer.agent.md';
    await put(
      profilePath,
      [
        '---',
        'name: Reviewer',
        'tools: [inspect-source, run-workspace-command]',
        '---',
        'Review the task using repository conventions.',
      ].join('\n')
    );
    await put('workspace/project/.agents/skills/config/SKILL.md', 'Review configuration changes.');
    await put('outside/SKILL.md', 'Do not expose an outside workspace.');
    await fs.symlink(
      path.join(tmp, 'outside'),
      path.join(tmp, 'workspace', 'project', '.agents', 'skills', 'outside'),
      'junction'
    );
    const workspace = path.join(tmp, 'workspace');
    const project = path.join(workspace, 'project');
    const visible = await listAssistantCustomizations({ workspace, project });
    expect(visible.map((skill) => skill.id).sort()).toEqual([
      'project:.agents/skills/config/SKILL.md',
      'workspace:.github/agents/reviewer.agent.md',
    ]);
    const registry = new StudioAgentToolRegistry();
    for (const name of ['inspect-source', 'run-workspace-command', 'search-workspace']) {
      registry.register({
        name,
        title: name,
        description: name,
        activity: 'inspect',
        risk: 'read',
        inputSchema: { type: 'object' },
        async execute() {
          return { ok: true };
        },
      });
    }
    const profile = visible.find((entry) => entry.kind === 'profile')!;
    const input = {
      selection: { root: workspace, id: profile.id, hash: profile.hash },
      workspace,
      project,
      registry,
    };
    await expect(applySelectedAssistantProfile(input)).resolves.toContain('repository conventions');
    expect(registry.list().map((entry) => entry.name)).toEqual(['inspect-source']);
    await put(profilePath, 'Revised instructions.');
    await expect(applySelectedAssistantProfile(input)).rejects.toThrow('profile changed');
  });

  it('creates independent branches from committed HEAD and reopens the recorded project', async () => {
    const tracked = await put('repository/api/source.txt', 'committed\n');
    const repo = path.join(tmp, 'repository');
    const git = (...args: string[]) => exec('git', args, { cwd: repo });
    await git('init', '--quiet');
    await git('add', 'api/source.txt');
    await git(
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'user.name=Workspai Fixture',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--quiet',
      '-m',
      'Fixture'
    );
    await fs.writeFile(tracked, 'uncommitted source\n');
    const storage = path.join(tmp, 'storage');
    const store = new AssistantGitWorktrees(storage);
    const [one, two] = await Promise.all([
      store.create(path.dirname(tracked), 'First'),
      store.create(path.dirname(tracked), 'Second'),
    ]);
    const fileOne = await store.openPath(one);
    const fileTwo = await store.openPath(two);
    expect(fileOne).not.toBe(fileTwo);
    await fs.writeFile(path.join(fileOne, 'source.txt'), 'first worktree\n');
    expect(await fs.readFile(path.join(fileTwo, 'source.txt'), 'utf8')).toBe('committed\n');
    expect(await fs.readFile(tracked, 'utf8')).toBe('uncommitted source\n');
    const restarted = new AssistantGitWorktrees(storage);
    expect((await restarted.list()).map((entry) => entry.id).sort()).toEqual(
      [one.id, two.id].sort()
    );
    await expect(restarted.openedPath(fileTwo)).resolves.toBe(fileTwo);
    await expect(restarted.openedPath(repo)).resolves.toBeUndefined();
    const unsafe = new AssistantGitWorktrees(path.join(repo, 'private-storage'));
    await expect(unsafe.create(repo, 'Invalid checkout')).rejects.toThrow(
      'outside the source repository'
    );
    await expect(fs.stat(path.join(repo, 'private-storage'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});

describe('Assistant automations', () => {
  it('runs each slot once across windows and persists only valid strict scope receipts', async () => {
    const workspacePath = tmp;
    let now = Date.parse('2026-01-01T10:00:00Z');
    let scopeFromCli = 'project:api';
    let gateMode = 'strict';
    const runner = vi.fn(async () => ({
      exitCode: 0,
      events: [],
      lastLifecycleEvent: null,
      failed: false,
      result: {
        schemaVersion: 'workspai-cli-operation-result-v1',
        operation: 'workspace verify',
        status: 'success',
        exitCode: 0,
        artifact: {
          schemaVersion: 'workspace-verify.v1',
          generatedAt: new Date(now).toISOString(),
          workspacePath,
          scope: scopeFromCli,
          policyMode: 'warn',
          summary: { verdict: 'ready', exitCode: 0 },
          gate: { mode: gateMode, passed: true, exitCode: 0 },
        },
      },
      stdout: 'private raw test data',
      stderr: '',
    }));
    const directory = path.join(tmp, 'automations');
    let isOpen = true;
    const start = () =>
      new AssistantAutomations(
        directory,
        async (root) => isOpen && root === tmp,
        runner,
        () => now
      );
    const first = start();
    const job = await first.create(tmp, 'daily', 'project:api');
    const second = start();
    now += ASSISTANT_AUTOMATION_PERIODS.daily;
    isOpen = false;
    await first.tick();
    expect(runner).not.toHaveBeenCalled();
    isOpen = true;
    await Promise.all([first.tick(), second.tick()]);
    expect(runner).toHaveBeenCalledTimes(1);
    expect(runner).toHaveBeenCalledWith(
      expect.objectContaining({
        command: [
          'workspace',
          'verify',
          '--strict',
          '--json',
          '--scope',
          'project:api',
          '--workspace',
          tmp,
        ],
        cwd: tmp,
      })
    );
    expect(await second.history(job.id)).toMatchObject([
      { status: 'passed', trigger: 'scheduled', slot: now },
    ]);
    scopeFromCli = 'workspace';
    expect(await second.runNow(job.id)).toMatchObject({ status: 'failed' });
    scopeFromCli = 'project:api';
    gateMode = 'default';
    expect(await first.runNow(job.id)).toMatchObject({ status: 'failed' });
    const saved = await fs.readFile(path.join(directory, job.id, 'history.json'), 'utf8');
    expect(saved).not.toContain('private raw test data');
    await first.setEnabled(job.id, false);
    now += ASSISTANT_AUTOMATION_PERIODS.daily;
    await second.tick();
    expect(runner).toHaveBeenCalledTimes(3);
  });

  it('keeps scheduled slot evidence across history rotation and refuses a removed project', async () => {
    let now = Date.parse('2026-01-01T10:00:00Z');
    let projectExists = true;
    const runner = vi.fn(async () => ({
      exitCode: 0,
      events: [],
      lastLifecycleEvent: null,
      failed: false,
      result: null,
      stdout: '',
      stderr: '',
    }));
    const directory = path.join(tmp, 'automations');
    const store = new AssistantAutomations(
      directory,
      async (_root, scope) => scope === 'project:api' && projectExists,
      runner,
      () => now
    );
    const job = await store.create(tmp, 'daily', 'project:api');
    now += ASSISTANT_AUTOMATION_PERIODS.daily;
    await store.tick();
    for (let index = 0; index < 31; index++) {
      await store.runNow(job.id);
    }
    expect((await store.history(job.id)).every((run) => run.trigger === 'manual')).toBe(true);
    await store.tick();
    expect(runner).toHaveBeenCalledTimes(32);
    projectExists = false;
    await expect(store.runNow(job.id)).rejects.toThrow('verification scope has changed');
    expect(runner).toHaveBeenCalledTimes(32);
  });

  it('serializes verification across different jobs on one workspace', async () => {
    let release!: () => void;
    let entered!: () => void;
    const running = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const detached = new Promise<void>((resolve) => {
      release = resolve;
    });
    const runner = vi.fn(async () => {
      entered();
      await detached;
      return {
        exitCode: 0,
        events: [],
        lastLifecycleEvent: null,
        failed: false,
        result: null,
        stdout: '',
        stderr: '',
      };
    });
    const directory = path.join(tmp, 'automations');
    const first = new AssistantAutomations(directory, async () => true, runner);
    const second = new AssistantAutomations(directory, async () => true, runner);
    const one = await first.create(tmp, 'daily', 'project:api');
    const two = await second.create(tmp, 'weekly');
    const inProgress = first.runNow(one.id);
    try {
      await running;
      await expect(second.runNow(two.id)).rejects.toThrow(
        'verification for this workspace is already active'
      );
      expect(runner).toHaveBeenCalledTimes(1);
    } finally {
      release();
      await inProgress;
    }
    await second.runNow(two.id);
    expect(runner).toHaveBeenCalledTimes(2);
  });
});
