<!-- workspai-release-announcement
{
  "productId": "workspai-vscode",
  "headline": "Make task completion traceable to project checks",
  "summary": "Assistant can bind multilingual task outcomes to immutable criteria and fresh, project-scoped CLI receipts.",
  "highlights": [
    { "icon": "🎯", "text": "Plan up to 16 task acceptance criteria in the user's language" },
    { "icon": "🧪", "text": "Verify only checks declared by the selected project" },
    { "icon": "🧾", "text": "Review a fresh receipt for every criterion" },
    { "icon": "🔒", "text": "Manage supported native hooks only after approval" }
  ]
}
-->

# Workspai VS Code v0.53.0

Published December 19, 2026. **Publication status: Published.**

Marketplace package identities: [Chistiq — Workspai – AI Coding Agent & Workspace Intelligence](https://marketplace.visualstudio.com/items?itemName=chistiq.workspai-vscode) and [RapidKit — Workspai – AI Coding Assistant](https://marketplace.visualstudio.com/items?itemName=rapidkit.rapidkit-vscode). Both VSIX variants are generated from the same source with `corepack npm run package`.

This release is validated against Workspai CLI 0.86.0. Workspai CLI 0.80.0 or newer
remains compatible; the extension bundles the official 0.86.0 runtime and matching
dependency closure.

## Assistant task acceptance

- Agent and Goal can plan a task goal for requests with explicit or independent
  acceptance outcomes. The proposal is bound to exact registered project names,
  project paths, the request summary, and every criterion. Planning requires
  one-time approval before writing the immutable criteria artifact.
- Use one to sixteen criteria with stable, lowercase, language-neutral IDs.
  Keep the summary and expected outcomes in the user's language. A criterion
  binds to a declared project check or is marked as an observation; criteria
  cannot supply an executable or arbitrary arguments.
- Run verification for the complete goal or one criterion. The extension
  accepts the result only when its goal ID, fingerprint, status schema, project
  scope, criteria, and receipts match the saved CLI contract.
- Each passed project-check criterion must have a matching declared check,
  exit code zero, and stable before/after source fingerprints. The CLI reports
  observations as missing; agent prose, a patch, or an exit code by itself is
  not completion proof.
- Verification runs declared checks with one-time approval. `noRun` reviews
  saved evidence without executing checks. Stale, unavailable, blocked, failed,
  skipped, or observation-only criteria keep the task incomplete.
- When Agent or Goal creates a task-acceptance goal, Studio blocks session
  completion until that exact goal is verified. Source changes after that
  verification in the still-open session require verification again.

## Safer task routing

Assistant passes the complete original task to `workspai agent context` over
UTF-8 stdin, preserving multiline formatting. CLI 0.85.0+ bounds this input to
4 KiB and rejects malformed UTF-8; the extension does not truncate oversized
requests or interpolate task text in shell syntax or command arguments.

On CLI 0.86.0, Assistant receives the CLI-authored capability packet by default
with task context. It validates the mirrored schema, UTF-8 byte budget, and
canonical digest before using task-relevant action bindings to prioritize
existing tools. Capability suggestions do not establish host registration,
availability, permission, invocation, verification, or model compliance. The
model retains access to the selected mode's other native, VS Code, and enabled
MCP tools, and the extension's existing approval and scope rules still govern
actions. The compatible CLI floor remains 0.80.0; older CLI versions use the
route view.

## Native agent hooks

- **Inspect native agent hooks** reports Workspai-owned configuration for
  Codex, Claude Code, and Gemini CLI.
- **Manage native agent hooks** can install or remove those project-scoped
  entries only after one-time user approval. Existing non-Workspai entries are
  preserved by the CLI adapter.
- Installed configuration is not proof that the host trusted, loaded, or
  activated the hooks, and it does not prove model compliance. Assistant
  reports activation as `not-observed`.
- The CLI native pre-tool installer does not configure VS Code's Copilot
  harness. Copilot sessions can use the extension's contributed read-only tools
  when enabled; use Workspai Assistant for its scoped execution and approval
  flow. These are separate tool surfaces.

## Shared tools for VS Code agents

Supported VS Code agent sessions, including Copilot-harness sessions with
Workspai's extension tools enabled, can use the read-only Language Model Tools
for multilingual task context, Graph search/entities/evidence/path, canonical
project agent entry, project commands and lifecycle planning, pinned CLI help
and command discovery, versioned product knowledge, and the Create kit/module
catalog. Users manage extension-tool availability in the active host's tool
picker. These tools require a trusted open filesystem folder for project reads,
reject ambiguous project scope, and do not execute commands or edit source.

The legacy `@workspai` Chat Participant is a separate integration. VS Code
marks Chat Participants as deprecated and unsupported in the Copilot harness;
the API remains available for Local-harness compatibility until Local is
removed in February 2027. The Workspai Assistant retains richer scope-aware
tools for actions that require user approval and verification; enabled VS Code
and MCP host tools remain discoverable there according to host support and user
settings. See [VS Code's migration guidance](https://code.visualstudio.com/docs/agent-customization/migrate-customizations).

## Runtime and compatibility

The extension pins Workspai CLI 0.86.0 and its official package closure. It
ships the matching command inventory, verified-goal contracts, and Assistant
knowledge snapshot. The minimum compatible CLI remains 0.80.0.

Optional terminal installation:

```bash
npm install -g workspai@0.86.0
workspai --version
```

## Release validation

Release validation results are tracked separately in CI. This release note does
not claim that a complete cross-platform validation matrix passed.
