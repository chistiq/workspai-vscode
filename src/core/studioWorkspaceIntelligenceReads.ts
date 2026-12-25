import fs from 'fs-extra';
import { createHash } from 'node:crypto';
import path from 'node:path';
import cliClosure from '../../contracts/official-cli-closure.v1.json';
import { inspectStudioWorkspaceInventory } from './studioWorkspaceInventory.js';
import { requireStudioWorkspaceDirectory } from './studioWorkspaceAvailability.js';
import { buildWorkspaceGraphSearchCommand } from './workspaceGraphSearchCommand.js';
import { projectStudioGraphObservation } from './studioGraphObservation.js';
import type { StudioAgentToolResult } from './studioAgentToolRegistry.js';
import { resolveStudioReadProject, type StudioReadScope } from './studioReadProject.js';
import { readStudioProjectContext } from './studioProjectContext.js';
import { studioPathWithin } from './studioInventoryScope.js';
import { matchesStudioTaskRouteContract } from './studioTaskRouteContracts.js';
import { createStudioCli085Features } from './studioCli085Features.js';
import {
  STUDIO_AGENT_CAPABILITY_PACKET_MINIMUM_CLI_VERSION,
  inspectStudioAgentCapabilityPacketBudget,
  projectStudioCapabilityToolCandidates,
  validateStudioAgentCapabilityPacket,
  type StudioAgentCapabilityPacket,
} from './studioAgentCapabilityPacket.js';
import { compareSemver } from './cliVersionPolicy.js';

export type StudioGraphReadRequest = {
  query: string;
  operation?: 'search' | 'entities' | 'evidence' | 'path';
  target?: string;
  kind?: string;
  limit?: number;
  scope?: 'workspace' | 'project';
  workspacePath: string;
  projectPath?: string;
  project?: string;
  expectedGraphHash?: string;
  approvedWorkspacePath?: string;
  signal?: AbortSignal;
};
export type StudioTaskContextRequest = ScopedRead & {
  task: string;
  path?: string;
  limit?: number;
  view?: 'route' | 'full' | 'capabilities';
  maxBytes?: number;
  automatic?: boolean;
  /** Set only after the host authorizes the scoped Graph metadata refresh. */
  refreshIfStale?: boolean;
  /** Set only after the host authorizes this exact canonical workspace read. */
  approvedWorkspacePath?: string;
  signal?: AbortSignal;
};
export type StudioLifecyclePlanRequest = ScopedRead & { path: string; checks?: string[] };
export type StudioTaskAcceptancePlanRequest = ScopedRead & {
  projects: string[];
  summary: string;
  requirements: import('./studioCli085Features.js').StudioTaskAcceptanceCriterion[];
};
export type StudioTaskAcceptanceVerifyRequest = ScopedRead & {
  goalId: string;
  criterion?: string;
  noRun?: boolean;
};
export type StudioAgentEnforcementRequest = ScopedRead & {
  project?: string;
  operation: 'status' | 'install' | 'uninstall';
  forAgent?: 'all' | 'codex' | 'claude' | 'gemini';
};
type ScopedRead = StudioReadScope;
export type StudioIntelligenceReadRunner = (input: {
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

const runCli: StudioIntelligenceReadRunner = async (input) => {
  const { runRapidkitStreaming } = await import('./streamingRapidkitRunner.js');
  return runRapidkitStreaming({
    command: input.command,
    cwd: input.cwd,
    ...(input.stdin === undefined ? {} : { stdin: input.stdin }),
    featureLabel: 'Assistant scoped intelligence retrieval',
    timeoutMs: 120_000,
    abortSignal: input.signal,
  });
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function notCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error('Intelligence retrieval was cancelled.');
  }
}
async function awaitScopedRead<T>(task: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return task;
  }
  let onAbort: (() => void) | undefined;
  try {
    const cancelled = new Promise<never>((_, reject) => {
      onAbort = () => reject(new Error('Intelligence retrieval was cancelled.'));
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
    return await Promise.race([task, cancelled]);
  } finally {
    if (onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}
function samePath(left: string, right: string): boolean {
  return process.platform === 'win32'
    ? path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase()
    : path.resolve(left) === path.resolve(right);
}
const fallback =
  'Use source search, language intelligence, diagnostics, project-native checks or other applicable tools. Do not adopt, repair or run the full intelligence chain merely to answer this request.';
const ROUTE_BYTES = 8192;
const FULL_CONTEXT_BYTES = 24576;
// Keep room for the tool-result envelope and the rest of the model turn budget.
const CAPABILITY_PACKET_BYTES = ROUTE_BYTES;
const ALLOW_LEGACY_CAPABILITY_PACKET_UNDERCOUNT =
  compareSemver(cliClosure.cli.version, '0.86.2') < 0;
const DEFAULT_TASK_CONTEXT_VIEW =
  compareSemver(cliClosure.cli.version, STUDIO_AGENT_CAPABILITY_PACKET_MINIMUM_CLI_VERSION) >= 0
    ? 'capabilities'
    : 'route';
const AUTOMATIC_ROUTE_TIMEOUT_MS = 5000;
export const STUDIO_LIFECYCLE_CHECK_NAME =
  '^(?:(?:make|package-script)/)?[A-Za-z0-9][A-Za-z0-9:_-]{0,79}$';
const CHECK_NAME = new RegExp(STUDIO_LIFECYCLE_CHECK_NAME, 'u');
const SHA256 = /^[a-f0-9]{64}$/u;

function portablePath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= 2000 &&
    !/[\0\r\n]/u.test(value) &&
    !path.win32.isAbsolute(value) &&
    !path.posix.isAbsolute(value) &&
    !/^[A-Za-z]:/u.test(value) &&
    !value.replaceAll('\\', '/').split('/').includes('..')
  );
}

function packetBytes(packet: Record<string, unknown>): number {
  return Buffer.byteLength(`${JSON.stringify(packet)}\n`, 'utf8');
}

function packetHashMatches(packet: Record<string, unknown>): boolean {
  const { integrity, ...payload } = packet;
  const expected = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  return record(integrity).algorithm === 'sha256' && record(integrity).payloadHash === expected;
}

async function exactTaskProject(request: ScopedRead, approvedWorkspacePath?: string) {
  const selected = await resolveStudioReadProject(request);
  const native = selected.inventory.management !== 'workspai';
  const inventoryScope = 'scope' in selected.inventory ? selected.inventory.scope : undefined;
  const root =
    selected.projectPath ??
    (native &&
    request.project === undefined &&
    selected.inventory.availability.status === 'available'
      ? await fs.realpath(inventoryScope?.projectPath ?? request.workspacePath)
      : undefined);
  if (!root) {
    throw new Error('Select an exact project before retrieving scoped task evidence.');
  }
  const inventory = approvedWorkspacePath
    ? await inspectStudioWorkspaceInventory(approvedWorkspacePath)
    : selected.inventory;
  const project = inventory.projects.find((entry) => samePath(entry.path, root));
  if (
    approvedWorkspacePath &&
    (!project ||
      inventory.management !== 'workspai' ||
      !inventory.workspace ||
      !samePath(inventory.workspace.path, approvedWorkspacePath))
  ) {
    throw new Error('The approved workspace has no verified registration for this source.');
  }
  if (!project && !native) {
    throw new Error('The selected source directory is not an exact workspace project entry.');
  }
  await requireStudioWorkspaceDirectory(root);
  return {
    root,
    explicitRoot: Boolean(selected.projectPath || inventoryScope?.projectPath),
    native: native && !approvedWorkspacePath,
    workspace: inventory.workspace?.name,
    projectNames: project ? [project.id, project.name] : [path.basename(root)],
  };
}

function taskIdentityMatches(
  packet: Record<string, unknown>,
  project: Awaited<ReturnType<typeof exactTaskProject>>
): boolean {
  const scope = record(packet.scope);
  const expectedName = project.projectNames.includes(String(scope.project));
  if (project.native) {
    return (
      expectedName &&
      packet.status === 'partial' &&
      ['not-workspai-managed', 'resolution-blocked'].includes(String(scope.binding)) &&
      scope.workspace === null &&
      scope.projectPath === '.' &&
      record(packet.graph).status === 'unavailable'
    );
  }
  return (
    (expectedName &&
      scope.binding === 'canonical-project-member' &&
      scope.workspace === project.workspace) ||
    (packet.status === 'partial' &&
      record(packet.grounding).status === 'unavailable' &&
      record(packet.graph).status === 'unavailable' &&
      scope.project === path.basename(project.root) &&
      scope.projectPath === '.' &&
      scope.workspace === null &&
      ['canonical-project-member', 'not-workspai-managed', 'resolution-blocked'].includes(
        String(scope.binding)
      ))
  );
}

function routeActionPathsMatch(packet: Record<string, unknown>): boolean {
  const actions = packet.actions as Array<Record<string, unknown>>;
  return actions.every((action) => {
    if (action.id === 'source.inspect') {
      return (action.files as unknown[]).every((file) => portablePath(record(file).path));
    }
    if (action.id !== 'lifecycle.test' && action.id !== 'lifecycle.review') {
      return true;
    }
    const owner = record(action.workspaceOwner);
    const validation = record(action.validation);
    const behavior = record(validation.behavior);
    const checks = [
      ...(Array.isArray(validation.checks) ? validation.checks : []),
      ...(Array.isArray(validation.requestedChecks) ? validation.requestedChecks : []),
      behavior.preview,
    ];
    return [
      action.cwd,
      action.manifest,
      action.sourceManifest,
      action.focus,
      owner.root,
      owner.manifest,
      behavior.source,
      ...checks.flatMap((check) => {
        const command = record(check);
        const checkOwner = record(command.workspaceOwner);
        return [command.cwd, command.manifest, checkOwner.root, checkOwner.manifest];
      }),
    ]
      .filter((value) => value !== undefined)
      .every(portablePath);
  });
}

function taskRouteMatches(
  packet: Record<string, unknown>,
  project: Awaited<ReturnType<typeof exactTaskProject>>,
  maxBytes: number
): boolean {
  const budget = record(packet.budget);
  if (
    budget.maxBytes !== maxBytes ||
    budget.usedBytes !== packetBytes(packet) ||
    packetBytes(packet) > maxBytes ||
    !matchesStudioTaskRouteContract(packet, 'route')
  ) {
    return false;
  }
  if (packet.status === 'insufficient-budget') {
    return Number(budget.requiredBytes) > maxBytes;
  }
  if (packet.status === 'project-selection-required') {
    return true;
  }
  const graph = record(packet.graph);
  const preflight = record(record(packet.execution).preflight);
  return (
    taskIdentityMatches(packet, project) &&
    portablePath(record(packet.scope).projectPath) &&
    record(record(packet.execution).projectRoot).relativePath === '.' &&
    (graph.coverage !== 'project-source-only' || graph.evidence === undefined) &&
    (!Array.isArray(preflight.blockers) ||
      preflight.blockers.every((blocker) => portablePath(record(blocker).cwd))) &&
    routeActionPathsMatch(packet) &&
    packetHashMatches(packet)
  );
}

function taskExecutionGuidance(packet: Record<string, unknown>): string[] {
  const actions = (packet.actions as unknown[]).map(record);
  const lifecycle = actions.filter((action) => String(action.id).startsWith('lifecycle.'));
  const guidance = [];
  if (record(packet.graph).coverage === 'project-source-only') {
    guidance.push(
      'Graph candidates are project-source locators. Inspect live source for relationships or proof.'
    );
  }
  if (record(record(packet.execution).preflight).environment === 'cli-process') {
    guidance.push(
      'Preflight reports what the CLI process observed. Verify required tools in the execution environment before replacing or installing any tool.'
    );
  }
  if (lifecycle.length) {
    guidance.push(
      'Use argvSequence as separate executable and args calls, in order, at the reported cwd. Treat command as display text. Keep setup separate from verification and use normal approval.',
      'If lifecycle.select carries --check selectors, pass them verbatim as checks to plan-project-lifecycle after locating the source path.'
    );
  }
  if (lifecycle.some((action) => action.workspacePython !== undefined)) {
    guidance.push(
      'For workspace Python fallback, pass the exact workspacePython.executable locator to run-workspace-command. Keep the project cwd and verify the required Python dependencies; the host resolves ownership and asks for approval.'
    );
  }
  if (lifecycle.some((action) => record(action.validation).behavior !== undefined)) {
    guidance.push(
      'For browser observation, start a declared preview in its project cwd and verify the actual requested behavior with browser-page or an available browser tool. A successful build alone does not establish that behavior.'
    );
  }
  return guidance;
}

/** Same retrieval in sidebar, native Ask and repair; no independent graph cache. */
export function studioWorkspaceIntelligenceReaders(run: StudioIntelligenceReadRunner = runCli) {
  const cliFeatures = createStudioCli085Features(run);
  return {
    async prepareTaskContext(request: StudioTaskContextRequest): Promise<StudioAgentToolResult> {
      const deadline = request.automatic
        ? AbortSignal.timeout(AUTOMATIC_ROUTE_TIMEOUT_MS)
        : undefined;
      const signal =
        deadline && request.signal
          ? AbortSignal.any([deadline, request.signal])
          : (deadline ?? request.signal);
      try {
        notCancelled(signal);
        if (
          typeof request.task !== 'string' ||
          !request.task.trim() ||
          Buffer.byteLength(request.task, 'utf8') > 4096 ||
          request.task.includes('\0')
        ) {
          throw new Error('Task context requires a non-empty request of at most 4096 UTF-8 bytes.');
        }
        if (request.path !== undefined && !portablePath(request.path)) {
          throw new Error('Task context path must be project-relative and remain in the project.');
        }
        const view = request.view ?? DEFAULT_TASK_CONTEXT_VIEW;
        if (view !== 'route' && view !== 'full' && view !== 'capabilities') {
          throw new Error('Task context view must be route, full, or capabilities.');
        }
        const limit = request.limit ?? (view === 'full' ? 8 : 4);
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 12) {
          throw new Error('Task context Graph limit must be an integer from 1 to 12.');
        }
        let maxBytes =
          request.maxBytes ??
          (view === 'route'
            ? ROUTE_BYTES
            : view === 'capabilities'
              ? CAPABILITY_PACKET_BYTES
              : FULL_CONTEXT_BYTES);
        const minBytes = view === 'full' ? ROUTE_BYTES : 1024;
        const maxAllowedBytes = FULL_CONTEXT_BYTES;
        if (!Number.isSafeInteger(maxBytes) || maxBytes < minBytes || maxBytes > maxAllowedBytes) {
          throw new Error(
            `Task context byte budget must be an integer from ${minBytes} to ${maxAllowedBytes}.`
          );
        }
        const project = await awaitScopedRead(
          exactTaskProject({ ...request, signal }, request.approvedWorkspacePath),
          signal
        );
        if (request.refreshIfStale && (!request.approvedWorkspacePath || request.automatic)) {
          throw new Error('Task route refresh requires an explicit scoped workspace approval.');
        }
        const execute = (useView: 'route' | 'full' | 'capabilities') =>
          run({
            command: [
              'agent',
              'context',
              ...(project.explicitRoot || request.approvedWorkspacePath
                ? ['--project', project.root]
                : []),
              '--task-stdin',
              '--for-agent',
              'generic',
              '--limit',
              String(limit),
              '--max-bytes',
              String(maxBytes),
              ...(request.path ? ['--path', request.path.replaceAll('\\', '/')] : []),
              ...(request.approvedWorkspacePath
                ? ['--workspace', request.approvedWorkspacePath]
                : []),
              ...(request.refreshIfStale ? ['--refresh-if-stale'] : []),
              ...(useView === 'full' ? [] : ['--view', useView]),
            ],
            cwd: project.root,
            stdin: request.task.trim(),
            signal,
          });
        notCancelled(signal);
        let execution = await awaitScopedRead(execute(view), signal);
        notCancelled(signal);
        let resultView = view;
        const commandError = record(record(execution.result).error);
        const capabilityViewFailure = [
          execution.stderr,
          typeof commandError.message === 'string' ? commandError.message : undefined,
        ]
          .filter((value): value is string => typeof value === 'string' && value.length > 0)
          .join('\n');
        const unsupportedCapabilitiesView =
          view === 'capabilities' &&
          execution.failed &&
          execution.exitCode !== 0 &&
          /--view/iu.test(capabilityViewFailure) &&
          /(?:unknown|unsupported|invalid|expected|must be|capabilities)/iu.test(
            capabilityViewFailure
          );
        if (unsupportedCapabilitiesView) {
          resultView = 'route';
          maxBytes = Math.min(request.maxBytes ?? ROUTE_BYTES, FULL_CONTEXT_BYTES);
          execution = await awaitScopedRead(execute(resultView), signal);
        } else if (
          view === 'route' &&
          execution.failed &&
          execution.exitCode === 1 &&
          request.approvedWorkspacePath === undefined &&
          /^(?:error:\s*)?unknown option ['"]--view['"]\s*$/imu.test(execution.stderr ?? '') &&
          maxBytes >= ROUTE_BYTES
        ) {
          resultView = 'full';
          maxBytes = request.maxBytes ?? FULL_CONTEXT_BYTES;
          execution = await awaitScopedRead(execute(resultView), signal);
        }
        notCancelled(signal);
        const context = record(execution.result);
        if (resultView === 'capabilities') {
          const route = record(context.route);
          const routeBudget = record(route.budget);
          const routeMaxBytes = routeBudget.maxBytes;
          const packetStatus = context.status;
          const packetRefusal =
            packetStatus === 'project-selection-required' || packetStatus === 'insufficient-budget';
          const validPacket =
            !execution.failed &&
            execution.exitCode === 0 &&
            validateStudioAgentCapabilityPacket(
              context,
              maxBytes,
              ALLOW_LEGACY_CAPABILITY_PACKET_UNDERCOUNT
            ) &&
            context.status === route.status &&
            typeof routeMaxBytes === 'number' &&
            Number.isSafeInteger(routeMaxBytes) &&
            routeMaxBytes >= 1024 &&
            routeMaxBytes <= ROUTE_BYTES &&
            taskRouteMatches(route, project, routeMaxBytes);
          if (!validPacket) {
            throw new Error(
              execution.stderr ||
                'Installed Workspai returned no valid project-bound agent capability packet.'
            );
          }
          const packet = context as StudioAgentCapabilityPacket;
          const budgetInspection = inspectStudioAgentCapabilityPacketBudget(
            packet,
            maxBytes,
            ALLOW_LEGACY_CAPABILITY_PACKET_UNDERCOUNT
          )!;
          return {
            ok: true,
            output: {
              authority: 'installed-workspai-agent-capability-packet',
              view: 'capabilities',
              summary: `Task capability packet: ${String(packetStatus)} for ${String(record(route.scope).project)}.`,
              exitCode: execution.exitCode,
              context: packet,
              budgetInspection,
              toolCandidates: projectStudioCapabilityToolCandidates(packet),
              instruction: [
                packetRefusal
                  ? 'Follow the packet recovery without widening project scope. No capability is available, approved, executed, or verified merely because it appears in the packet.'
                  : 'Use this task-scoped packet to choose relevant tools. Confirm candidate tools against the live Studio catalog with search-studio-tools and host/MCP tools with list-host-tools. Treat bindings as routing metadata, not permission; preserve each tool’s current scope and approval rules. Other native, language, editor, browser, MCP and project tools remain available when they better fit the request. Support and host observation fields do not prove availability or model compliance.',
                ...(budgetInspection.status === 'self-reference-underreported'
                  ? [
                      `The CLI-reported packet size is ${budgetInspection.reportedBytes} bytes, while the actual serialized packet is ${budgetInspection.serializedBytes} bytes. The actual size fits the enforced budget; use the measured size and do not treat the reported count as exact.`,
                    ]
                  : []),
              ].join(' '),
              ...(!packetRefusal ? { executionGuidance: taskExecutionGuidance(route) } : {}),
            },
          };
        }
        const scope = record(context.scope);
        const packetTask = record(context.task);
        const contextBudget = record(context.budget);
        const portableProjectPath = scope.projectPath;
        const status = String(context.status);
        const selectionRequired = status === 'project-selection-required';
        const refusal = selectionRequired || status === 'insufficient-budget';
        const acceptedStatus = [
          'ready',
          'partial',
          'insufficient-budget',
          'project-selection-required',
        ].includes(status);
        const validSelectionRefusal =
          selectionRequired &&
          typeof context.message === 'string' &&
          context.message.length > 0 &&
          Array.isArray(context.nextActions) &&
          context.nextActions.length > 0 &&
          Array.isArray(context.recovery) &&
          context.recovery.length > 0 &&
          !('grounding' in context) &&
          !('graph' in context) &&
          !('lifecycle' in context);
        const validBudgetRefusal =
          status === 'insufficient-budget' &&
          contextBudget.maxBytes === maxBytes &&
          typeof contextBudget.requiredBytes === 'number' &&
          Number.isSafeInteger(contextBudget.requiredBytes) &&
          contextBudget.requiredBytes > contextBudget.maxBytes &&
          contextBudget.accounting === 'utf8-json-with-newline' &&
          typeof context.message === 'string' &&
          Array.isArray(context.nextActions) &&
          context.nextActions.length > 0;
        const validPacketBudget =
          contextBudget.maxBytes === maxBytes &&
          contextBudget.usedBytes === packetBytes(context) &&
          contextBudget.usedBytes <= maxBytes &&
          contextBudget.accounting === 'utf8-json-with-newline';
        const exitMatches =
          (!execution.failed && execution.exitCode === 0) || (refusal && execution.exitCode === 2);
        const validFullContext =
          context.schemaVersion === 'workspai.agent-task-context.v1' &&
          acceptedStatus &&
          (selectionRequired
            ? validSelectionRefusal
            : status === 'insufficient-budget'
              ? validBudgetRefusal
              : taskIdentityMatches(context, project) &&
                portablePath(portableProjectPath) &&
                packetTask.text === request.task.trim() &&
                packetTask.use === 'retrieval-query' &&
                packetTask.authority === 'user-request' &&
                packetHashMatches(context) &&
                validPacketBudget);
        if (
          !exitMatches ||
          !(resultView === 'route'
            ? taskRouteMatches(context, project, maxBytes)
            : validFullContext)
        ) {
          throw new Error(
            execution.stderr || 'Installed Workspai returned no valid project-bound task context.'
          );
        }
        return {
          ok: true,
          output: {
            authority: 'installed-workspai-task-context',
            view: resultView,
            summary: selectionRequired
              ? 'Project selection requires clarification; no parent or descendant context was substituted.'
              : status === 'insufficient-budget'
                ? 'The complete task context exceeded its byte budget; no partial context was returned.'
                : `Task ${resultView}: ${status} for project ${String(scope.project)}.`,
            exitCode: execution.exitCode,
            context,
            instruction: refusal
              ? 'Use the structured recovery and keep the existing execution scope and approvals.'
              : 'Resolve file and command paths from the selected project root. Inspect current source before editing and verify after the last edit.',
            ...(resultView === 'route' && !refusal
              ? { executionGuidance: taskExecutionGuidance(context) }
              : {}),
          },
        };
      } catch (error) {
        if (request.automatic && !request.signal?.aborted) {
          return {
            ok: true,
            output: {
              authority: 'assistant-task-context-preparation',
              status: 'unavailable',
              summary: deadline?.aborted
                ? 'The automatic task route exceeded its time budget.'
                : 'No usable automatic task route was returned.',
              reason: deadline?.aborted
                ? 'deadline'
                : (error instanceof Error ? error.message : String(error)).slice(0, 360),
              instruction: fallback,
            },
          };
        }
        return {
          ok: false,
          error: `${error instanceof Error ? error.message : String(error)} ${fallback}`,
        };
      }
    },
    planTaskAcceptanceGoal: cliFeatures.planTaskAcceptanceGoal,
    verifyTaskAcceptanceGoal: cliFeatures.verifyTaskAcceptanceGoal,
    manageAgentEnforcement: cliFeatures.manageAgentEnforcement,
    async planProjectLifecycle(
      request: StudioLifecyclePlanRequest
    ): Promise<StudioAgentToolResult> {
      try {
        if (!portablePath(request.path)) {
          throw new Error('Lifecycle lookup requires a project-relative source path.');
        }
        const checks = request.checks ?? [];
        if (
          !Array.isArray(checks) ||
          checks.length > 3 ||
          checks.some((check) => typeof check !== 'string' || !CHECK_NAME.test(check)) ||
          new Set(checks).size !== checks.length
        ) {
          throw new Error('Supply up to three distinct manifest check names.');
        }
        const project = await exactTaskProject(request);
        const source = path.posix.normalize(request.path.replaceAll('\\', '/')).replace(/\/$/u, '');
        const resolved = await fs.realpath(path.resolve(project.root, source));
        if (!studioPathWithin(project.root, resolved)) {
          throw new Error('Lifecycle lookup path resolves outside the selected project.');
        }
        notCancelled(request.signal);
        const execution = await run({
          command: [
            'project',
            'lifecycle',
            'plan',
            '--project',
            project.root,
            '--path',
            source,
            '--max-bytes',
            String(ROUTE_BYTES),
            '--strict',
            '--json',
            ...checks.flatMap((check) => ['--check', check]),
          ],
          cwd: project.root,
          signal: request.signal,
        });
        notCancelled(request.signal);
        const plan = record(execution.result);
        const selection = record(plan.selection);
        const budget = record(plan.budget);
        const status = plan.status;
        const success = !execution.failed && execution.exitCode === 0;
        const exitMatches = status === 'ready' ? success : execution.exitCode === 2;
        const usedBytes = packetBytes(plan);
        if (
          !exitMatches ||
          !matchesStudioTaskRouteContract(plan, 'lifecycle') ||
          selection.mode !== 'closest-unit' ||
          selection.path !== source ||
          (status !== 'path-not-mapped' && budget.maxBytes !== ROUTE_BYTES) ||
          (status === 'insufficient-budget'
            ? Number(budget.requiredBytes) <= ROUTE_BYTES
            : (status === 'ready' || status === 'no-lifecycle-units') &&
              (budget.usedBytes !== usedBytes || usedBytes > ROUTE_BYTES))
        ) {
          throw new Error(
            execution.stderr || 'Installed Workspai returned no valid scoped lifecycle plan.'
          );
        }
        return {
          ok: true,
          output: {
            authority: 'installed-workspai-project-lifecycle',
            summary: `Lifecycle plan: ${String(status)} for ${source}.`,
            exitCode: execution.exitCode,
            plan,
            instruction:
              'Inspect the selected manifest, cwd and runner before execution. Apply the normal approval checks for commands and setup. A plan does not attest to a check result.',
          },
        };
      } catch (error) {
        return {
          ok: false,
          error: `${error instanceof Error ? error.message : String(error)} ${fallback}`,
        };
      }
    },
    async inspectProjectAgentEntry(request: ScopedRead): Promise<StudioAgentToolResult> {
      try {
        notCancelled(request.signal);
        const selected = await resolveStudioReadProject(request);
        if (
          !selected.projectPath ||
          selected.inventory.management !== 'workspai' ||
          !selected.inventory.workspace
        ) {
          throw new Error(
            'Select an exact registered project from inspect-workspace before checking agent entry.'
          );
        }
        const project = selected.inventory.projects.find((entry) =>
          samePath(entry.path, selected.projectPath!)
        );
        if (!project) {
          throw new Error('The selected project has no canonical workspace membership.');
        }
        const execution = await run({
          command: ['agent', 'bootstrap', '--for-agent', 'generic', '--strict', '--json'],
          cwd: selected.projectPath,
          signal: request.signal,
        });
        notCancelled(request.signal);
        const receipt = record(execution.result);
        const identity = record(receipt.project);
        const workspace = record(receipt.workspace);
        const integrity = record(receipt.integrity);
        const valid =
          receipt.schemaVersion === 'workspai.agent-bootstrap-receipt.v1' &&
          receipt.statusScope === 'agent-grounding' &&
          ['ready', 'degraded', 'blocked'].includes(String(receipt.status)) &&
          /^[a-f0-9]{64}$/.test(String(receipt.receiptId)) &&
          [project.id, project.name].includes(String(identity.name)) &&
          workspace.name === selected.inventory.workspace.name &&
          workspace.resolved === true &&
          integrity.portable === true &&
          integrity.absolutePathsEmitted === false &&
          integrity.algorithm === 'sha256' &&
          /^[a-f0-9]{64}$/.test(String(integrity.payloadHash)) &&
          Array.isArray(receipt.checks) &&
          Array.isArray(receipt.nextActions);
        // Exit 2 is the CLI's strict degraded/blocked verdict, not a failure to observe it.
        const exitMatchesReceipt =
          (!execution.failed && execution.exitCode === 0) ||
          (receipt.status !== 'ready' && execution.exitCode === 2);
        if (!valid || !exitMatchesReceipt) {
          throw new Error(
            execution.stderr || 'CLI returned no valid project-bound agent grounding receipt.'
          );
        }
        const checks = receipt.checks as unknown[];
        const findings = checks.filter((check) => record(check).status !== 'passed');
        return {
          ok: true,
          output: {
            authority: 'installed-project-agent-entry',
            summary: `Project agent grounding: ${receipt.status}. Feature, environment and release checks remain separate.`,
            exitCode: execution.exitCode,
            groundingReady: receipt.status === 'ready',
            projectContext: await readStudioProjectContext({
              projectPath: selected.projectPath,
              projectName: String(identity.name),
              workspaceName: selected.inventory.workspace.name,
            }),
            receipt: {
              ...receipt,
              checks: findings.slice(0, 20),
              nextActions: (receipt.nextActions as unknown[]).slice(0, 10),
            },
            coverage: {
              totalChecks: checks.length,
              passedChecks: checks.length - findings.length,
              omittedFindings: Math.max(0, findings.length - 20),
            },
            instruction:
              'This is an agent-grounding observation, not project environment, feature, test or release verification. A degraded or blocked receipt limits architecture claims; continue applicable source inspection, edits and project checks. Do not make bootstrap a prerequisite for unrelated work or repeat it without changed evidence.',
          },
        };
      } catch (error) {
        return {
          ok: false,
          error: `${error instanceof Error ? error.message : String(error)} ${fallback}`,
        };
      }
    },
    async graphSearch(request: StudioGraphReadRequest): Promise<StudioAgentToolResult> {
      try {
        notCancelled(request.signal);
        const operation = request.operation ?? 'search';
        if (
          !['search', 'entities', 'evidence', 'path'].includes(operation) ||
          typeof request.query !== 'string' ||
          !request.query.trim() ||
          request.query.length > 500 ||
          /[\0\r\n]/.test(request.query)
        ) {
          throw new Error(
            'Graph retrieval requires a supported operation and a query/entity/kind of 1 to 500 characters.'
          );
        }
        if (request.scope !== undefined && !['workspace', 'project'].includes(request.scope)) {
          throw new Error('Unknown Graph retrieval scope.');
        }
        if (
          request.expectedGraphHash !== undefined &&
          (operation !== 'evidence' || !SHA256.test(request.expectedGraphHash))
        ) {
          throw new Error(
            'Graph revision requires an evidence lookup and a lowercase SHA-256 hash.'
          );
        }
        const limit = request.limit ?? 12;
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
          throw new Error('Graph limit must be an integer from 1 to 50.');
        }
        for (const value of [request.target, request.kind]) {
          if (
            value !== undefined &&
            (typeof value !== 'string' ||
              !value.trim() ||
              value.length > 500 ||
              /[\0\r\n]/.test(value))
          ) {
            throw new Error('Invalid Graph target/kind.');
          }
        }
        if (request.approvedWorkspacePath && request.scope === 'workspace') {
          throw new Error(
            'An approved alternate workspace read is limited to the selected project.'
          );
        }
        const approvedProject = request.approvedWorkspacePath
          ? await exactTaskProject(request, request.approvedWorkspacePath)
          : undefined;
        const selected = await resolveStudioReadProject(request);
        const inventory = request.approvedWorkspacePath
          ? await inspectStudioWorkspaceInventory(request.approvedWorkspacePath)
          : selected.inventory;
        if (
          !inventory.workspace ||
          inventory.management !== 'workspai' ||
          !('scope' in inventory) ||
          !inventory.scope?.workspacePath
        ) {
          throw new Error('No resolved Workspai workspace owns this scope.');
        }
        const root = inventory.scope.workspacePath;
        if (request.projectPath && !approvedProject) {
          const owning = await inspectStudioWorkspaceInventory(request.workspacePath);
          if (
            owning.management === 'workspai' &&
            owning.workspace &&
            !samePath(owning.workspace.path, root)
          ) {
            throw new Error('The selected project belongs to a different workspace.');
          }
        }
        const projectPath =
          approvedProject?.root ??
          selected.projectPath ??
          ('projectPath' in inventory.scope ? inventory.scope.projectPath : undefined);
        const project = projectPath
          ? inventory.projects.find((entry) => samePath(entry.path, projectPath))
          : undefined;
        const projectScoped =
          request.scope === 'project' ||
          (request.scope !== 'workspace' &&
            Boolean(request.project || request.projectPath || projectPath));
        if (projectScoped && !project) {
          throw new Error('Selected project has no unambiguous canonical membership.');
        }
        const scope = projectScoped ? `project:${project!.id}` : undefined;
        const command = buildWorkspaceGraphSearchCommand({
          query: request.query,
          operation,
          target: request.target,
          kind: request.kind,
          limit,
          scope,
          expectedGraphHash: request.expectedGraphHash,
        });
        notCancelled(request.signal);
        const execution = await run({ command, cwd: root, signal: request.signal });
        notCancelled(request.signal);
        const result = record(execution.result);
        const revisionMatches =
          request.expectedGraphHash === undefined || result.graphHash === request.expectedGraphHash;
        const ok =
          !execution.failed &&
          execution.exitCode === 0 &&
          Object.keys(result).length > 0 &&
          revisionMatches;
        const revisionChanged = record(result.error).code === 'workspace.graph.revision.changed';
        const projected = projectStudioGraphObservation(revisionMatches ? result : {});
        return {
          ok,
          output: {
            operation,
            query: request.query,
            limit,
            scope: scope ?? 'workspace',
            coverage: {
              graphRevision: result.graphHash,
              graphSourceHash: result.graphSourceHash,
              totalMatches: result.totalMatches,
              truncated: result.truncated,
              budget:
                JSON.stringify(result.budget ?? null).length <= 2000
                  ? result.budget
                  : { omittedByExtension: true },
            },
            exitCode: execution.exitCode,
            result: projected.result,
            extensionProjection: projected.projection,
            instruction:
              'Proof-backed retrieval, not exhaustive source inspection or verified completion. Follow proof locators; missing relationships are not proven. CLI coverage and extensionProjection omissions are separate; inspect a narrower entity/evidence query or source for omitted proof bodies. Inspect current source before edits. CLI owns Graph freshness; reads may rebuild its derived cache. ' +
              (ok ? '' : fallback),
          },
          ...(ok
            ? {}
            : {
                error: revisionChanged
                  ? 'Graph revision changed. Run a fresh scoped search before expanding evidence.'
                  : execution.stderr ||
                    'Graph retrieval returned no usable structured result. ' + fallback,
              }),
        };
      } catch (error) {
        return {
          ok: false,
          error: `${error instanceof Error ? error.message : String(error)} ${fallback}`,
        };
      }
    },
    async inspectProjectCommands(request: ScopedRead): Promise<StudioAgentToolResult> {
      try {
        notCancelled(request.signal);
        let cwd = (await resolveStudioReadProject(request)).projectPath;
        if (!cwd) {
          throw new Error(
            'Supply project with an exact identity from inspect-workspace, or select a project entry; a workspace root is not a project.'
          );
        }
        await requireStudioWorkspaceDirectory(cwd);
        cwd = await fs.realpath(path.resolve(cwd));
        notCancelled(request.signal);
        const execution = await run({
          command: ['project', 'commands', '--json'],
          cwd,
          signal: request.signal,
        });
        notCancelled(request.signal);
        const result = record(execution.result);
        const ok =
          !execution.failed &&
          execution.exitCode === 0 &&
          result.scope === 'project' &&
          result.schemaVersion === 1 &&
          typeof result.commandMap === 'object' &&
          result.commandMap !== null &&
          !Array.isArray(result.commandMap);
        return {
          ok,
          output: {
            authority: 'installed-project-capabilities',
            exitCode: execution.exitCode,
            result: execution.result,
            instruction:
              'Project-specific capability evidence, not global command availability or completed execution. Respect command owner/status, moduleSupport, runtime candidates and lifecycle coverage; unsupported Core mutation does not prohibit general coding. ' +
              (ok ? '' : fallback),
          },
          ...(ok
            ? {}
            : {
                error:
                  execution.stderr ||
                  'CLI returned no supported project capability contract. ' + fallback,
              }),
        };
      } catch (error) {
        return {
          ok: false,
          error: `${error instanceof Error ? error.message : String(error)} ${fallback}`,
        };
      }
    },
  };
}
