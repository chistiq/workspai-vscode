import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  ASSISTANT_RECORD_ID,
  assistantDirectoryIdentity,
  assistantObject,
  readAssistantRecord,
  writeAssistantRecord,
} from './assistantFeatureStorage.js';
import { runRapidkitStreaming, type StreamingRunResult } from './streamingRapidkitRunner.js';
import { isWorkspaceVerifyReport } from './workspaceVerifyReader.js';

export const ASSISTANT_AUTOMATION_PERIODS = { daily: 86_400_000, weekly: 604_800_000 } as const;
type Period = keyof typeof ASSISTANT_AUTOMATION_PERIODS;

export type AssistantAutomation = {
  schemaVersion: 1;
  id: string;
  workspace: Awaited<ReturnType<typeof assistantDirectoryIdentity>>;
  scope?: string;
  period: Period;
  anchor: number;
  enabled: boolean;
};

export type AssistantAutomationRun = {
  startedAt: string;
  completedAt?: string;
  status: 'running' | 'passed' | 'failed' | 'interrupted';
  trigger: 'manual' | 'scheduled';
  slot?: number;
  exitCode?: number;
  summary: string;
};

const MAX_HISTORY = 30;
const MAX_AUTOMATIONS = 30;
const PROJECT_SCOPE = /^project:[\p{L}\p{N}_.@/-]{1,140}$/u;
type AutomationHistory = {
  schemaVersion: 1;
  lastScheduledSlot?: number;
  runs: AssistantAutomationRun[];
};

function parseDefinition(value: unknown): AssistantAutomation | undefined {
  const record = assistantObject(value);
  const workspace = assistantObject(record.workspace);
  if (
    record.schemaVersion !== 1 ||
    typeof record.id !== 'string' ||
    !ASSISTANT_RECORD_ID.test(record.id) ||
    !['daily', 'weekly'].includes(String(record.period)) ||
    typeof record.anchor !== 'number' ||
    !Number.isSafeInteger(record.anchor) ||
    record.anchor < 0 ||
    typeof record.enabled !== 'boolean' ||
    typeof workspace.realPath !== 'string' ||
    !path.isAbsolute(workspace.realPath) ||
    !Number.isSafeInteger(workspace.dev) ||
    !Number.isSafeInteger(workspace.ino) ||
    (record.scope !== undefined &&
      (typeof record.scope !== 'string' || !PROJECT_SCOPE.test(record.scope)))
  ) {
    return undefined;
  }
  return record as unknown as AssistantAutomation;
}

function processAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

class AutomationInProgress extends Error {}

function interruptAbandonedRuns(
  runs: AssistantAutomationRun[],
  now: number
): AssistantAutomationRun[] {
  return runs.map((run) =>
    run.status === 'running'
      ? {
          ...run,
          completedAt: new Date(now).toISOString(),
          status: 'interrupted',
          summary: 'The previous host stopped before recording a result.',
        }
      : run
  );
}

export class AssistantAutomations {
  private readonly controller = new AbortController();
  private timer?: ReturnType<typeof setInterval>;
  private ticking = false;
  private reportIssue?: (message: string) => void;
  private readonly reportedIssues = new Set<string>();

  constructor(
    private readonly directory: string,
    private readonly isAuthorizedWorkspace: (workspace: string, scope?: string) => Promise<boolean>,
    private readonly runner: (
      options: Parameters<typeof runRapidkitStreaming>[0]
    ) => Promise<StreamingRunResult> = runRapidkitStreaming,
    private readonly now = Date.now
  ) {}

  start(onError: (message: string) => void): void {
    if (this.timer) {
      return;
    }
    this.reportIssue = onError;
    const poll = () =>
      void this.tick().catch(() =>
        this.warnOnce('storage', 'Workspai automation storage is unavailable.')
      );
    this.timer = setInterval(poll, 30_000);
    this.timer.unref();
    poll();
  }

  private warnOnce(id: string, message: string): void {
    if (!this.reportedIssues.has(id)) {
      this.reportedIssues.add(id);
      this.reportIssue?.(message);
    }
  }

  dispose(): void {
    clearInterval(this.timer);
    this.controller.abort();
  }

  private folder(id: string): string {
    if (!ASSISTANT_RECORD_ID.test(id)) {
      throw new Error('Invalid automation identity.');
    }
    return path.join(this.directory, id);
  }

  async list(): Promise<AssistantAutomation[]> {
    const names = await fs.readdir(this.directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') {
        throw error;
      }
      return [];
    });
    const definitions = await Promise.all(
      names
        .filter((name) => ASSISTANT_RECORD_ID.test(name))
        .map((id) =>
          this.read(id).catch(() => {
            this.warnOnce(id, `Could not read automation ${id}. Other schedules remain active.`);
            return undefined;
          })
        )
    );
    return definitions.filter((value): value is AssistantAutomation => Boolean(value));
  }

  private async read(id: string): Promise<AssistantAutomation | undefined> {
    const value = parseDefinition(
      await readAssistantRecord(path.join(this.folder(id), 'definition.json'))
    );
    return value?.id === id ? value : undefined;
  }

  async create(workspace: string, period: Period, scope?: string): Promise<AssistantAutomation> {
    if (
      !Object.hasOwn(ASSISTANT_AUTOMATION_PERIODS, period) ||
      (scope && !PROJECT_SCOPE.test(scope))
    ) {
      throw new Error('Select a supported schedule and a registered project scope.');
    }
    if ((await this.list()).length >= MAX_AUTOMATIONS) {
      throw new Error('The local automation limit has been reached.');
    }
    const identity = await assistantDirectoryIdentity(workspace);
    if (!(await this.isAuthorizedWorkspace(identity.realPath, scope))) {
      throw new Error(
        'Open the trusted Workspai workspace and select a current verification scope.'
      );
    }
    const definition = {
      schemaVersion: 1 as const,
      id: randomUUID(),
      workspace: identity,
      period,
      ...(scope ? { scope } : {}),
      enabled: true,
      anchor: this.now(),
    };
    await writeAssistantRecord(
      path.join(this.folder(definition.id), 'definition.json'),
      definition
    );
    return definition;
  }

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    await this.locked(id, async (definition) => {
      await writeAssistantRecord(path.join(this.folder(id), 'definition.json'), {
        ...definition,
        enabled,
        anchor: enabled ? this.now() : definition.anchor,
      });
    });
  }

  async history(id: string): Promise<AssistantAutomationRun[]> {
    return (await this.readHistory(id)).runs;
  }

  private historyPath(id: string): string {
    return path.join(this.folder(id), 'history.json');
  }

  private async readHistory(id: string): Promise<AutomationHistory> {
    const previous = await readAssistantRecord(this.historyPath(id));
    const history = assistantObject(previous);
    const records = previous === undefined ? [] : Array.isArray(previous) ? previous : history.runs;
    const slot = history.lastScheduledSlot;
    if (
      (!Array.isArray(previous) && previous !== undefined && history.schemaVersion !== 1) ||
      (slot !== undefined &&
        (typeof slot !== 'number' || !Number.isSafeInteger(slot) || slot < 0)) ||
      !Array.isArray(records) ||
      records.length > MAX_HISTORY ||
      !records.every(
        (run: AssistantAutomationRun) =>
          run &&
          typeof run.startedAt === 'string' &&
          Number.isFinite(Date.parse(run.startedAt)) &&
          (run.completedAt === undefined || Number.isFinite(Date.parse(run.completedAt))) &&
          (run.exitCode === undefined || Number.isSafeInteger(run.exitCode)) &&
          (run.slot === undefined || Number.isSafeInteger(run.slot)) &&
          typeof run.summary === 'string' &&
          run.summary.length <= 500 &&
          ['running', 'passed', 'failed', 'interrupted'].includes(run.status) &&
          ['scheduled', 'manual'].includes(run.trigger)
      )
    ) {
      throw new Error('Automation history is invalid.');
    }
    const lastScheduledSlot = records.reduce<number | undefined>(
      (last, run) => (run.slot === undefined ? last : Math.max(last ?? 0, run.slot)),
      slot
    );
    return { schemaVersion: 1, lastScheduledSlot, runs: records };
  }

  private workspaceLease(definition: AssistantAutomation): string {
    const root = definition.workspace.realPath;
    const identity = createHash('sha256')
      .update(process.platform === 'win32' ? root.toLowerCase() : root)
      .digest('hex');
    return path.join(this.directory, 'workspace-leases', identity);
  }

  private async locked<T>(
    id: string,
    action: (definition: AssistantAutomation) => Promise<T>
  ): Promise<T> {
    const initial = await this.read(id);
    if (!initial) {
      throw new Error('The automation no longer exists.');
    }
    const locks = this.workspaceLease(initial);
    const owner = path.join(locks, `${process.pid}-${randomUUID()}`);
    // A hard link publishes a fully written lease atomically. The owner name
    // allows a future host to recover a terminated process without a timer race.
    await fs.mkdir(locks, { recursive: true, mode: 0o700 });
    await fs.writeFile(owner, JSON.stringify({ pid: process.pid, jobId: id }), {
      flag: 'wx',
      mode: 0o600,
    });
    const lockPath = path.join(locks, 'lock');
    // Keep the owner identity in the inode so recovery does not scan files.
    try {
      try {
        await fs.link(owner, lockPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          throw new AutomationInProgress(
            'A verification for this workspace is already active. Recover a terminated run from its history.'
          );
        }
        throw error;
      }
      try {
        const definition = await this.read(id);
        if (!definition || this.workspaceLease(definition) !== locks) {
          throw new Error('The automation was removed.');
        }
        return await action(definition);
      } finally {
        await fs.unlink(lockPath);
      }
    } finally {
      await fs.rm(owner, { force: true });
    }
  }

  async recover(id: string): Promise<void> {
    const definition = await this.read(id);
    if (!definition) {
      throw new Error('The automation no longer exists.');
    }
    const lock = path.join(this.workspaceLease(definition), 'lock');
    const recovery = `${lock}.recovery`;
    const handle = await fs.open(recovery, 'wx', 0o600).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        throw new Error('There is no interrupted automation lease to recover.');
      }
      throw error;
    });
    try {
      const record = assistantObject(await readAssistantRecord(lock, 1024));
      if (record.jobId !== id || typeof record.pid !== 'number' || processAlive(record.pid)) {
        throw new Error('There is no interrupted automation lease to recover.');
      }
      const history = await this.readHistory(id);
      await writeAssistantRecord(this.historyPath(id), {
        ...history,
        runs: interruptAbandonedRuns(history.runs, this.now()),
      });
      await fs.unlink(lock);
    } finally {
      await handle.close();
      await fs.unlink(recovery);
    }
  }

  async runNow(id: string): Promise<AssistantAutomationRun> {
    return this.locked(id, (definition) => this.execute(definition, 'manual'));
  }

  private async execute(
    definition: AssistantAutomation,
    trigger: AssistantAutomationRun['trigger'],
    slot?: number
  ) {
    if (this.controller.signal.aborted) {
      throw new Error('The automation host is closing.');
    }
    const target = await assistantDirectoryIdentity(definition.workspace.realPath);
    if (
      target.realPath !== definition.workspace.realPath ||
      target.dev !== definition.workspace.dev ||
      target.ino !== definition.workspace.ino ||
      !(await this.isAuthorizedWorkspace(target.realPath, definition.scope))
    ) {
      throw new Error(
        'The automation workspace is closed, untrusted, or its verification scope has changed.'
      );
    }
    const history = await this.readHistory(definition.id);
    const previous = interruptAbandonedRuns(history.runs, this.now());
    const started: AssistantAutomationRun = {
      startedAt: new Date(this.now()).toISOString(),
      status: 'running',
      trigger,
      ...(slot ? { slot } : {}),
      summary: 'Workspace verification started.',
    };
    const persist = (current: AssistantAutomationRun) =>
      writeAssistantRecord(this.historyPath(definition.id), {
        schemaVersion: 1,
        lastScheduledSlot: slot ?? history.lastScheduledSlot,
        runs: [current, ...previous].slice(0, MAX_HISTORY),
      } satisfies AutomationHistory);
    await persist(started);
    let result: AssistantAutomationRun = {
      ...started,
      status: 'failed',
      summary: 'The CLI did not return verification evidence for the scheduled scope.',
    };
    try {
      const report = await this.runner({
        command: [
          'workspace',
          'verify',
          '--strict',
          '--json',
          '--scope',
          definition.scope ?? 'workspace',
          '--workspace',
          target.realPath,
        ],
        cwd: target.realPath,
        featureLabel: 'Assistant scheduled workspace verification',
        timeoutMs: 120_000,
        abortSignal: this.controller.signal,
      });
      const envelope = assistantObject(report.result);
      if (
        envelope.schemaVersion === 'workspai-cli-operation-result-v1' &&
        envelope.operation === 'workspace verify' &&
        envelope.status === 'success' &&
        envelope.exitCode === report.exitCode &&
        isWorkspaceVerifyReport(envelope.artifact)
      ) {
        const verification = envelope.artifact;
        const body = assistantObject(verification);
        const gate = assistantObject(body.gate);
        const timestamp = Date.parse(verification.generatedAt ?? '');
        const matches =
          typeof body.workspacePath === 'string' &&
          (await fs.realpath(body.workspacePath).catch(() => '')) === target.realPath &&
          body.scope === (definition.scope ?? 'workspace') &&
          timestamp >= Date.parse(started.startedAt) - 1000 &&
          timestamp <= this.now() + 1000;
        if (matches) {
          const passed =
            !report.failed &&
            report.exitCode === 0 &&
            verification.summary?.verdict === 'ready' &&
            verification.summary.exitCode === 0 &&
            gate.mode === 'strict' &&
            gate.passed === true &&
            gate.exitCode === 0;
          result = {
            ...result,
            exitCode: report.exitCode,
            status: passed ? 'passed' : 'failed',
            summary: passed
              ? 'Strict workspace verification passed.'
              : 'Strict workspace verification reported findings. Review the current workspace evidence.',
          };
        }
      }
    } catch {
      // Private history stores the verdict and scope, never subprocess output.
    }
    if (this.controller.signal.aborted) {
      result = {
        ...result,
        status: 'interrupted',
        summary: 'The automation host stopped during verification.',
      };
    }
    result.completedAt = new Date(this.now()).toISOString();
    await persist(result);
    return result;
  }

  async tick(): Promise<void> {
    if (this.ticking || this.controller.signal.aborted) {
      return;
    }
    this.ticking = true;
    try {
      for (const definition of await this.list()) {
        if (!definition.enabled || this.controller.signal.aborted) {
          continue;
        }
        const period = ASSISTANT_AUTOMATION_PERIODS[definition.period];
        const slot =
          definition.anchor + Math.floor((this.now() - definition.anchor) / period) * period;
        if (slot <= definition.anchor) {
          continue;
        }
        try {
          if (
            ((await this.readHistory(definition.id)).lastScheduledSlot ?? -1) >= slot ||
            !(await this.isAuthorizedWorkspace(definition.workspace.realPath, definition.scope))
          ) {
            continue;
          }
          await this.locked(definition.id, async (current) => {
            if (
              current.enabled &&
              current.anchor === definition.anchor &&
              ((await this.readHistory(current.id)).lastScheduledSlot ?? -1) < slot
            ) {
              await this.execute(current, 'scheduled', slot);
              this.reportedIssues.delete(current.id);
            }
          });
        } catch (error) {
          if (!(error instanceof AutomationInProgress)) {
            this.warnOnce(
              definition.id,
              `Verification could not start for automation ${definition.id}.`
            );
          }
        }
      }
    } finally {
      this.ticking = false;
    }
  }
}
