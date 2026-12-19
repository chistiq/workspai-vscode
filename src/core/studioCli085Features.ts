import { createHash } from 'node:crypto';
import { open as openFile } from 'node:fs/promises';
import fs from 'fs-extra';
import path from 'node:path';
import cliClosure from '../../contracts/official-cli-closure.v1.json';

import { inspectStudioWorkspaceInventory } from './studioWorkspaceInventory.js';
import { studioPathWithin } from './studioInventoryScope.js';
import { readPreparedVerifiedGoal } from './workspaceGoals.js';
import {
  parseVerifiedGoalPlanResult,
  parseVerifiedGoalVerifyResult,
} from './verifiedGoalIntent.js';

export type StudioTaskAcceptanceCriterion = {
  id: string;
  expected: string;
  verification:
    | { kind: 'observation' }
    | { kind: 'project-check'; project: string; name: string; path?: string };
};

export type StudioCli085FeatureRunner = (input: {
  command: string[];
  cwd: string;
  stdin?: string;
  signal?: AbortSignal;
}) => Promise<{
  failed: boolean;
  exitCode: number | null;
  result?: unknown;
  stdout?: string;
  stderr?: string;
}>;

type WorkspaceScope = {
  workspacePath: string;
  projectPath?: string;
  signal?: AbortSignal;
};

type PlanRequest = WorkspaceScope & {
  projects: string[];
  summary: string;
  requirements: StudioTaskAcceptanceCriterion[];
};

type VerifyRequest = WorkspaceScope & {
  goalId: string;
  criterion?: string;
  noRun?: boolean;
};

type EnforcementRequest = WorkspaceScope & {
  project?: string;
  operation: 'status' | 'install' | 'uninstall';
  forAgent?: 'all' | 'codex' | 'claude' | 'gemini';
};

const ID = /^[a-z][a-z0-9_-]{0,63}$/u;
const GOAL_ID = /^goal-[A-Za-z0-9._-]{3,90}$/u;
const CHECK_NAME = /^(?:(?:make|package-script)\/)?[A-Za-z0-9][A-Za-z0-9:_-]{0,79}$/u;
const AGENT_HOSTS = new Set(['codex', 'claude', 'gemini']);
const MAX_CRITERIA_BYTES = 32 * 1024;
const CLI_AUTHORITY = `installed-workspai-cli-${cliClosure.cli.version}`;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function samePath(left: string, right: string): boolean {
  return process.platform === 'win32'
    ? path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase()
    : path.resolve(left) === path.resolve(right);
}

function rejectControls(value: string, label: string, maxLength: number): void {
  if (!value.trim() || value.length > maxLength || /\p{Cc}/u.test(value)) {
    throw new Error(
      `${label} must be non-empty, within ${maxLength} characters, and contain no control characters.`
    );
  }
}

export function parseStudioTaskAcceptanceDraft(
  summaryValue: unknown,
  requirementsValue: unknown
): { summary: string; requirements: StudioTaskAcceptanceCriterion[] } {
  if (typeof summaryValue !== 'string') {
    throw new Error('Task summary must be text.');
  }
  rejectControls(summaryValue, 'Task summary', 500);
  if (
    !Array.isArray(requirementsValue) ||
    requirementsValue.length < 1 ||
    requirementsValue.length > 16
  ) {
    throw new Error('Task acceptance requires between 1 and 16 criteria.');
  }
  const seen = new Set<string>();
  const requirements = requirementsValue.map((rawCriterion, index) => {
    const label = `Criterion ${index + 1}`;
    if (!rawCriterion || typeof rawCriterion !== 'object' || Array.isArray(rawCriterion)) {
      throw new Error(`${label} must be an object.`);
    }
    const criterion = record(rawCriterion);
    if (Object.keys(criterion).some((key) => !['id', 'expected', 'verification'].includes(key))) {
      throw new Error(`${label} contains an unsupported field.`);
    }
    if (typeof criterion.id !== 'string' || !ID.test(criterion.id) || seen.has(criterion.id)) {
      throw new Error(`${label} needs a unique lowercase ASCII id.`);
    }
    if (typeof criterion.expected !== 'string') {
      throw new Error(`${label} expected outcome must be text.`);
    }
    rejectControls(criterion.expected, `${label} expected outcome`, 500);
    seen.add(criterion.id);
    const verification = criterion.verification;
    if (!verification || typeof verification !== 'object' || Array.isArray(verification)) {
      throw new Error(`${label} needs an explicit verification rule.`);
    }
    const verificationRecord = record(verification);
    if (verificationRecord.kind === 'observation') {
      if (Object.keys(verificationRecord).length !== 1) {
        throw new Error(`${label} observation accepts only the kind field.`);
      }
      return {
        id: criterion.id,
        expected: criterion.expected,
        verification: { kind: 'observation' as const },
      };
    }
    if (
      verificationRecord.kind !== 'project-check' ||
      Object.keys(verificationRecord).some(
        (key) => !['kind', 'project', 'name', 'path'].includes(key)
      ) ||
      typeof verificationRecord.project !== 'string' ||
      verificationRecord.project.length > 160 ||
      !verificationRecord.project.trim() ||
      typeof verificationRecord.name !== 'string' ||
      !CHECK_NAME.test(verificationRecord.name) ||
      (verificationRecord.path !== undefined &&
        (typeof verificationRecord.path !== 'string' ||
          verificationRecord.path.length > 500 ||
          /[\\:\p{Cc}]/u.test(verificationRecord.path) ||
          verificationRecord.path
            .split('/')
            .some((part) => !part || part === '.' || part === '..')))
    ) {
      throw new Error(
        `${label} must use a declared check selector, not arbitrary commands or arguments.`
      );
    }
    rejectControls(verificationRecord.project, `${label} project`, 160);
    return {
      id: criterion.id,
      expected: criterion.expected,
      verification: {
        kind: 'project-check' as const,
        project: verificationRecord.project,
        name: verificationRecord.name,
        ...(verificationRecord.path === undefined ? {} : { path: verificationRecord.path }),
      },
    };
  });
  return { summary: summaryValue, requirements };
}

function validateCriteria(input: PlanRequest, projectNames: ReadonlySet<string>) {
  const task = parseStudioTaskAcceptanceDraft(input.summary, input.requirements);
  if (
    task.requirements.some(
      (criterion) =>
        criterion.verification.kind === 'project-check' &&
        !projectNames.has(criterion.verification.project)
    )
  ) {
    throw new Error('Each project check must refer to a project in the selected task scope.');
  }
  return task;
}

async function managedWorkspace(input: WorkspaceScope) {
  if (input.signal?.aborted) {
    throw new Error('The operation was cancelled.');
  }
  const inventory = await inspectStudioWorkspaceInventory(input.workspacePath);
  if (
    inventory.management !== 'workspai' ||
    !inventory.workspace ||
    inventory.workspaiSignature.status !== 'present' ||
    inventory.completeness !== 'registered-projects'
  ) {
    throw new Error(
      'This feature requires canonical registered-project evidence. Sync the workspace membership, or continue with native Assistant tools if the workspace is unmanaged.'
    );
  }
  const root = await fs.realpath(inventory.workspace.path);
  const projectEntries = await Promise.all(
    inventory.projects.map(async (project) => {
      try {
        return { ...project, path: await fs.realpath(project.path) };
      } catch {
        return undefined;
      }
    })
  );
  const canonicalInventory = {
    ...inventory,
    projects: projectEntries.filter(
      (project): project is NonNullable<typeof project> => project !== undefined
    ),
  };
  if (input.projectPath) {
    const source = await fs.realpath(input.projectPath);
    if (!canonicalInventory.projects.some((project) => samePath(project.path, source))) {
      throw new Error('The selected project is not a canonical member of this workspace.');
    }
  }
  return { root, inventory: canonicalInventory };
}

function selectProjects(
  inventory: Awaited<ReturnType<typeof inspectStudioWorkspaceInventory>>,
  requested: string[]
) {
  if (!inventory.workspace || inventory.management !== 'workspai') {
    throw new Error('Canonical registered project membership is required.');
  }
  if (!Array.isArray(requested) || requested.length < 1 || requested.length > 32) {
    throw new Error('Select between 1 and 32 exact registered projects.');
  }
  const selected = requested.map((selector) => {
    if (typeof selector !== 'string' || !selector.trim() || /[\0\r\n]/u.test(selector)) {
      throw new Error('Project selectors must be exact registered identities.');
    }
    const matches = inventory.projects.filter(
      (project) => project.id === selector || project.name === selector
    );
    if (matches.length !== 1) {
      throw new Error(`Project selector is missing or ambiguous: ${selector}`);
    }
    return matches[0];
  });
  if (new Set(selected.map((project) => project.name)).size !== selected.length) {
    throw new Error('Task goal scope cannot repeat a project.');
  }
  if (
    selected.some(
      (project) => inventory.projects.filter((entry) => entry.name === project.name).length !== 1
    )
  ) {
    throw new Error(
      'The CLI scope format requires each selected project name to be unique in the workspace.'
    );
  }
  if (selected.length > 1 && selected.some((project) => project.name.includes(','))) {
    throw new Error(
      'Project names containing commas cannot be represented in a project-set scope.'
    );
  }
  return selected;
}

async function ensureCriteriaDirectory(workspacePath: string): Promise<string> {
  const metadataRoot = path.join(workspacePath, '.workspai');
  const metadataStat = await fs.lstat(metadataRoot).catch(() => undefined);
  if (!metadataStat?.isDirectory() || metadataStat.isSymbolicLink()) {
    throw new Error('The canonical .workspai directory is unavailable or redirected.');
  }
  let directory = metadataRoot;
  for (const segment of ['task-acceptance', 'criteria']) {
    directory = path.join(directory, segment);
    await fs.mkdir(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') {
        throw error;
      }
    });
    const stat = await fs.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error('Task acceptance artifact directory must be a real directory.');
    }
  }
  const canonicalDirectory = await fs.realpath(directory);
  if (!studioPathWithin(workspacePath, canonicalDirectory)) {
    throw new Error('Task acceptance artifact directory resolves outside the workspace.');
  }
  return canonicalDirectory;
}

async function persistCriteria(workspacePath: string, payload: unknown): Promise<string> {
  const content = `${JSON.stringify(payload, null, 2)}\n`;
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > MAX_CRITERIA_BYTES) {
    throw new Error('Task criteria exceed the CLI 32 KiB limit.');
  }
  const digest = createHash('sha256').update(content, 'utf8').digest('hex');
  const directory = await ensureCriteriaDirectory(workspacePath);
  const file = path.join(directory, `${digest}.json`);
  try {
    const handle = await openFile(file, 'wx', 0o600);
    try {
      await handle.writeFile(content, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error;
    }
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== bytes) {
      throw new Error('An existing task criteria artifact failed integrity checks.');
    }
    const existing = await fs.readFile(file);
    if (!existing.equals(Buffer.from(content, 'utf8'))) {
      throw new Error('An existing task criteria artifact has conflicting content.');
    }
  }
  return path.relative(workspacePath, file).split(path.sep).join('/');
}

function ensureCliResult(execution: Awaited<ReturnType<StudioCli085FeatureRunner>>, label: string) {
  if (
    !execution.result ||
    typeof execution.result !== 'object' ||
    Array.isArray(execution.result)
  ) {
    throw new Error(
      execution.stderr?.trim() || `Workspai CLI returned no structured ${label} result.`
    );
  }
  return execution.result;
}

export function taskAcceptanceApprovalFingerprint(input: {
  workspacePath: string;
  projectPath?: string;
  projects: string[];
  summary: string;
  requirements: StudioTaskAcceptanceCriterion[];
}): string {
  return createHash('sha256').update(JSON.stringify(input), 'utf8').digest('hex');
}

export function agentEnforcementApprovalFingerprint(input: {
  workspacePath: string;
  projectPath?: string;
  project?: string;
  operation: 'install' | 'uninstall';
  forAgent: string;
}): string {
  return createHash('sha256').update(JSON.stringify(input), 'utf8').digest('hex');
}

export function createStudioCli085Features(run: StudioCli085FeatureRunner) {
  return {
    async planTaskAcceptanceGoal(input: PlanRequest) {
      try {
        const { root, inventory } = await managedWorkspace(input);
        const selected = selectProjects(inventory, input.projects);
        const selectedHostProjectPath = input.projectPath
          ? await fs.realpath(input.projectPath)
          : undefined;
        if (
          selectedHostProjectPath &&
          !selected.some((project) => samePath(project.path, selectedHostProjectPath))
        ) {
          throw new Error('Task scope must include the host-selected project.');
        }
        const projectNames = new Set(selected.map((project) => project.name));
        const task = validateCriteria(input, projectNames);
        const criteriaPath = await persistCriteria(root, task);
        const scope =
          selected.length === 1
            ? `project:${selected[0].name}`
            : `projects:${selected.map((project) => project.name).join(',')}`;
        const execution = await run({
          command: [
            'workspace',
            'goal',
            'plan',
            'task',
            '--scope',
            scope,
            '--criteria',
            criteriaPath,
            '--json',
          ],
          cwd: root,
          signal: input.signal,
        });
        const result = parseVerifiedGoalPlanResult(ensureCliResult(execution, 'task-goal plan'));
        const returnedCriteria = result.goal.criteria as {
          kind?: string;
          requirements?: StudioTaskAcceptanceCriterion[];
        };
        const exactCriteria =
          returnedCriteria.kind === 'task' &&
          JSON.stringify(returnedCriteria.requirements) === JSON.stringify(task.requirements) &&
          result.goal.summary === task.summary;
        const actualProjects: Array<{ projectName?: string; projectPath?: string }> =
          result.goal.scope.kind === 'project'
            ? [
                {
                  projectName: result.goal.scope.projectName,
                  projectPath: result.goal.scope.projectPath,
                },
              ]
            : result.goal.scope.kind === 'project-set'
              ? (result.goal.scope.projects ?? [])
              : [];
        const expectedProjects = await Promise.all(
          selected.map(async (project) => ({
            projectName: project.name,
            projectPath: await fs.realpath(project.path),
          }))
        );
        const exactScope =
          actualProjects.length === expectedProjects.length &&
          expectedProjects.every((expected) =>
            actualProjects.some(
              (actual) =>
                actual.projectName === expected.projectName &&
                typeof actual.projectPath === 'string' &&
                samePath(actual.projectPath, expected.projectPath)
            )
          );
        if (
          execution.failed ||
          execution.exitCode !== 0 ||
          result.goal.kind !== 'task' ||
          result.goal.workspace.path !== root ||
          !exactCriteria ||
          !exactScope ||
          result.status.goalId !== result.goal.id
        ) {
          throw new Error(
            execution.stderr?.trim() || 'The CLI did not confirm the requested task-goal scope.'
          );
        }
        return {
          ok: true,
          changed: true,
          output: {
            authority: CLI_AUTHORITY,
            summary: `Task acceptance goal ${result.goal.id} is ready for work.`,
            criteriaPath,
            goal: result.goal,
            status: result.status,
            resumed: result.resumed,
            instruction:
              'Keep these acceptance criteria immutable. After implementation call verify-task-acceptance-goal and report each CLI status separately. Observation criteria remain missing in CLI evidence; an agent statement cannot satisfy a verified task goal.',
          },
        };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    async verifyTaskAcceptanceGoal(input: VerifyRequest) {
      try {
        if (!GOAL_ID.test(input.goalId)) {
          throw new Error('Invalid task-goal id.');
        }
        if (input.criterion !== undefined && !ID.test(input.criterion)) {
          throw new Error('Criterion selector must be a stable lowercase id.');
        }
        const { root, inventory } = await managedWorkspace(input);
        const goal = await readPreparedVerifiedGoal(root, input.goalId);
        if (!goal || goal.kind !== 'task' || !samePath(goal.workspace.path, root)) {
          throw new Error('The selected id is not a valid task acceptance goal in this workspace.');
        }
        const goalProjects =
          goal.scope.kind === 'project'
            ? [{ projectName: goal.scope.projectName, projectPath: goal.scope.projectPath }]
            : goal.scope.kind === 'project-set'
              ? (goal.scope.projects ?? [])
              : [];
        if (
          goalProjects.length === 0 ||
          goalProjects.some(
            (entry) =>
              typeof entry.projectName !== 'string' ||
              typeof entry.projectPath !== 'string' ||
              !inventory.projects.some(
                (project) =>
                  project.name === entry.projectName && samePath(project.path, entry.projectPath!)
              )
          )
        ) {
          throw new Error(
            'Task-goal project scope no longer matches canonical workspace membership.'
          );
        }
        const selectedHostProjectPath = input.projectPath
          ? await fs.realpath(input.projectPath)
          : undefined;
        if (
          selectedHostProjectPath &&
          !goalProjects.some((entry) => samePath(entry.projectPath!, selectedHostProjectPath))
        ) {
          throw new Error('Task goal does not include the host-selected project.');
        }
        const execution = await run({
          command: [
            'workspace',
            'goal',
            'verify',
            input.goalId,
            '--json',
            ...(input.criterion ? ['--criterion', input.criterion] : []),
            ...(input.noRun ? ['--no-run'] : []),
          ],
          cwd: root,
          signal: input.signal,
        });
        const result = parseVerifiedGoalVerifyResult(
          ensureCliResult(execution, 'task-goal verification')
        );
        const status = result.status;
        const checks = Array.isArray(status.checks) ? status.checks : [];
        if (
          !result.goal ||
          result.goal.id !== goal.id ||
          result.goal.fingerprint !== goal.fingerprint ||
          status.schemaVersion !== 'workspai.verified-goal-status.v1' ||
          status.goalFingerprint !== goal.fingerprint ||
          !samePath(String(status.workspacePath ?? ''), root) ||
          !['planned', 'active', 'blocked', 'verified', 'failed', 'cancelled'].includes(
            status.state
          )
        ) {
          throw new Error('The CLI verification receipt is not bound to the saved task goal.');
        }
        const taskRequirements = goal.criteria.requirements;
        const requirementCount = Array.isArray(taskRequirements) ? taskRequirements.length : 0;
        const verified =
          status.state === 'verified' &&
          checks.length > 0 &&
          checks.every((check) => record(check).status === 'passed');
        // Exit 2 is the CLI's valid, evidence-bearing incomplete verdict.
        const validIncomplete =
          execution.exitCode === 2 &&
          !verified &&
          ['blocked', 'failed'].includes(status.state) &&
          requirementCount > 0 &&
          checks.length === requirementCount;
        if (
          status.goalId !== input.goalId ||
          (!verified && !validIncomplete) ||
          (execution.failed && !validIncomplete)
        ) {
          throw new Error(
            execution.stderr?.trim() || 'The CLI returned an invalid task verification receipt.'
          );
        }
        return {
          ok: true,
          cardBlocking: !verified,
          output: {
            authority: CLI_AUTHORITY,
            summary: verified
              ? `All ${checks.length} task criteria have passing CLI evidence.`
              : `Task acceptance remains incomplete: ${checks.filter((check) => record(check).status === 'passed').length}/${checks.length} criteria passed.`,
            goalId: input.goalId,
            goalFingerprint: goal.fingerprint,
            state: status.state,
            verified,
            checks,
            exitCode: execution.exitCode,
            instruction:
              'Only a CLI state of verified with every criterion passed is completion evidence. Missing, blocked, failed, skipped, or observation-only criteria remain incomplete; do not convert model prose into a CLI receipt.',
          },
        };
      } catch (error) {
        return {
          ok: false,
          cardBlocking: true,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
    async manageAgentEnforcement(input: EnforcementRequest) {
      try {
        if (!['status', 'install', 'uninstall'].includes(input.operation)) {
          throw new Error('Unsupported agent-enforcement operation.');
        }
        const { root, inventory } = await managedWorkspace(input);
        const selectedProjectPath = input.projectPath
          ? await fs.realpath(input.projectPath)
          : undefined;
        const projectMatches = selectedProjectPath
          ? inventory.projects.filter((entry) => samePath(entry.path, selectedProjectPath))
          : inventory.projects.filter(
              (entry) => entry.id === input.project || entry.name === input.project
            );
        if (projectMatches.length !== 1) {
          throw new Error(
            'Select one exact, unambiguous registered project before managing agent hooks.'
          );
        }
        const project = projectMatches[0];
        if (
          selectedProjectPath &&
          input.project !== undefined &&
          input.project !== project.id &&
          input.project !== project.name
        ) {
          throw new Error(
            'The requested project identity does not match the host-selected project.'
          );
        }
        const forAgent = input.forAgent ?? 'all';
        if (forAgent !== 'all' && !AGENT_HOSTS.has(forAgent)) {
          throw new Error('Unsupported native agent host.');
        }
        const execution = await run({
          command: [
            'agent',
            'enforcement',
            input.operation,
            '--project',
            project.path,
            '--for-agent',
            forAgent,
            '--json',
          ],
          cwd: project.path,
          signal: input.signal,
        });
        const result = record(ensureCliResult(execution, 'agent-enforcement'));
        const adapters = Array.isArray(result.adapters) ? result.adapters : [];
        const expectedHosts = forAgent === 'all' ? AGENT_HOSTS : new Set([forAgent]);
        const observedHosts = new Set(adapters.map((adapter) => String(record(adapter).host)));
        const valid =
          result.schemaVersion === 'workspai.agent-enforcement-install.v1' &&
          result.operation === input.operation &&
          result.project === path.basename(project.path) &&
          result.workspace === path.basename(root) &&
          adapters.length === expectedHosts.size &&
          observedHosts.size === adapters.length &&
          [...expectedHosts].every((host) => observedHosts.has(host)) &&
          adapters.every((adapter) => {
            const value = record(adapter);
            return (
              AGENT_HOSTS.has(String(value.host)) &&
              typeof value.config === 'string' &&
              value.config.length > 0 &&
              !path.posix.isAbsolute(value.config) &&
              !value.config.split('/').some((part) => part === '..') &&
              ['installed', 'missing', 'invalid'].includes(String(value.preflight)) &&
              ['installed', 'missing', 'invalid'].includes(String(value.preToolGate)) &&
              value.hostActivation === 'not-observed'
            );
          });
        if (!valid || execution.failed || execution.exitCode !== 0) {
          throw new Error(
            execution.stderr?.trim() || 'The CLI returned an incompatible enforcement status.'
          );
        }
        return {
          ok: true,
          changed: input.operation !== 'status',
          output: {
            authority: CLI_AUTHORITY,
            summary:
              input.operation === 'status'
                ? 'Native hook configuration inspected; host activation and model compliance are not observed.'
                : `Workspai-owned ${input.operation} entries were processed for ${project.name}.`,
            project: project.name,
            adapters,
            hostActivation: 'not-observed',
            instruction:
              'Installed configuration does not prove that the host loaded or activated hooks, and cannot prove model compliance. VS Code Copilot does not have a CLI-installed pre-tool gate; use the extension Assistant route and report its evidence separately.',
          },
        };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}
