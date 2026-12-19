import surface from '../../contracts/runtime-command-surface.v1.json';

export const STUDIO_INTELLIGENCE_USAGE_HINT =
  'When a compatible CLI supplies an agent capability packet, use its selected project, action bindings, effects and lifecycle guidance to route the current task; older pinned CLIs return the compatible route view. Confirm suggested Studio tools with search-studio-tools and host/MCP tools with list-host-tools. A declared capability or support value does not establish host availability, permission, invocation, verification or model compliance. Keep all existing approval and scope rules; use other native, language, editor, browser, MCP and project tools whenever they fit better. Request prepare-workspai-task-context when task context is missing or a new source path changes the route. Follow live source locators and pass exact check selectors to plan-project-lifecycle. Expand Graph IDs with query-workspace-graph and the supplied revision. Use canonicalWorkspace for a scoped Graph read when approved. In Agent, when structured recovery calls for a stale refresh and Graph is necessary, retry once with refreshIfStale through the approval prompt. Continue live source inspection if unavailable. Resolve work from the selected project root and report only checks observed after the last edit.';

export const STUDIO_INTELLIGENCE_KNOWLEDGE = {
  reference:
    'Bundled CLI contract and versioned intelligence/graph/agent-entry guides; inspect installed capabilities for runtime proof.',
  planes: [
    {
      owner: 'npm-wrapper',
      purpose:
        'Onboarding and product command orchestration; use installed command inventory/help for actual syntax and availability.',
    },
    {
      owner: 'python-core',
      purpose:
        'Delegated Core operations depend on the effective project contract. A registered/adopted project does not automatically support modules, upgrade or merge.',
    },
    {
      owner: 'project-runtime',
      purpose:
        'init/dev/start/build/test/lint/format use detected runtime/manifest capabilities, not one fixed npm workflow.',
      discovery: 'inspect-project-commands',
    },
    {
      owner: 'workspace-intelligence',
      families: surface.workspaceIntelligenceSubcommands,
      purpose:
        'Canonical modeling, relationships, change impact, evidence, verification and agent projections. Select only operations relevant to the request.',
    },
  ],
  retrieval: [
    {
      need: 'First actions for a project change',
      tool: 'prepare-workspai-task-context',
      scope:
        'Exact source project and an optional known relative path; prefers the bounded capability packet on compatible CLI and falls back to the route view on older pinned CLI.',
    },
    {
      need: 'Smallest route-only context',
      tool: 'prepare-workspai-task-context',
      view: 'route',
      scope:
        'Exact source project; use when the capability descriptors are unnecessary or a compact route is preferred.',
    },
    {
      need: 'Closest manifest-backed verification for a newly discovered path',
      tool: 'plan-project-lifecycle',
      scope: 'Existing source or test path inside the selected project.',
    },
    {
      need: 'Owners, dependencies, tests, architecture boundaries',
      tool: 'query-workspace-graph',
      operation: 'search',
      scope: 'Selected project by default; workspace for cross-project questions.',
    },
    {
      need: 'Inventory of an architectural kind',
      tool: 'query-workspace-graph',
      operation: 'entities',
    },
    {
      need: 'Why an entity or relationship is believed',
      tool: 'query-workspace-graph',
      operation: 'evidence',
    },
    { need: 'How two entities are connected', tool: 'query-workspace-graph', operation: 'path' },
    {
      need: 'Bounded agent context, report index, applicable operational skills',
      tool: 'inspect-evidence',
      artifacts: [
        '.workspai/reports/INDEX.json',
        '.workspai/reports/project-context-agent.json',
        '.workspai/reports/workspace-context-agent.json',
        '.workspai/reports/workspace-skills-index.json',
      ],
      caveat: 'Read only present, authorized locators; project entry and workspace scope differ.',
    },
  ],
  producers: [
    {
      need: 'Current canonical Model or accepted structural baseline',
      commands: ['workspace model', 'workspace snapshot'],
      caveat: 'Never replace the baseline before Diff merely to erase a change.',
    },
    {
      need: 'What changed and affected dependents',
      commands: ['workspace diff', 'workspace impact'],
    },
    {
      need: 'Environment, architecture and release evidence',
      commands: ['doctor', 'analyze', 'readiness', 'workspace contract verify', 'workspace verify'],
      caveat:
        'These are distinct verdicts; a successful graph query or bootstrap is not release readiness.',
    },
    {
      need: 'Complete governed intelligence decision chain',
      commandId: 'workspaceIntelligenceChain',
      caveat:
        'Use the CLI-owned canonical sequence when relevant. No mandatory chain for greetings, explanations or an unrelated edit.',
    },
    {
      need: 'Agent projections, explanations and automation',
      commands: [
        'workspace context',
        'workspace agent-sync',
        'workspace explain',
        'workspace why',
        'workspace trace',
        'workspace feedback',
        'workspace eval',
        'workspace mcp',
      ],
      caveat:
        'Inspect exact installed help and available host tools; these are capabilities, not compulsory steps.',
    },
  ],
  evidenceLimits:
    'Graph is derived from Model with revision/source hashes and bounded provider coverage. CLI graph reads validate freshness and may rebuild derived artifacts; inspect evidence and current source for the requested claim. No second extension cache assumes freshness across edits. Omitted results and unresolved calls remain unknown.',
  efficiency:
    'Question-sized retrieval can reduce model context compared with broad source loading. Savings depend on query quality, result size and cold/warm CLI cost; no fixed token saving is guaranteed. Reuse observed proof locators and avoid re-reading unchanged results.',
} as const;
