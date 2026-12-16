<!-- workspai-release-announcement
{
  "productId": "workspai-vscode",
  "headline": "Start with a project-scoped task route",
  "summary": "Assistant uses Workspai CLI 0.84.0 to find relevant source, identify declared checks, and preserve the selected project's execution scope.",
  "highlights": [
    { "icon": "🤖", "text": "Automatic task routing for project-scoped Agent and Plan requests" },
    { "icon": "🧪", "text": "Named project checks and approved shared Python execution" },
    { "icon": "🛠️", "text": "User controls for VS Code and MCP tools" }
  ]
}
-->

# Workspai VS Code v0.52.0

Released December 16, 2026. **Publication status: Published.**

This release is validated against Workspai CLI 0.84.0.
Workspai CLI 0.80.0 or newer remains compatible. Current routing and check
selection capabilities come with the pinned CLI.

## Assistant

- Agent and Plan read a compact task route when a project is selected. A slow
  or unavailable route leaves source inspection and native project tools
  available. Workspace-level requests can select their target before routing.
- Use project-relative source locators, revision-bound Graph evidence when
  available, and locally declared checks. Follow a preview command and observe
  browser behavior separately when the request calls for it.
- If the task requires Graph and its inputs changed, Agent can request
  one-time approval to refresh generated metadata for the selected project.
- Preserve exact named check selectors when asking the CLI for the closest
  project lifecycle. If the project needs the workspace's Python environment,
  Assistant can propose an approved invocation from the selected project
  directory. Dependency availability and check results come from execution.
- Choose the VS Code and MCP tools available to Assistant using
  **Manage Assistant Host Tools** in the Workspai view menu. Effectful tools still
  require approval.
- Start an Assistant session from a failed Test Explorer case. Supported
  Node and Vitest runners can verify the exact case after the final change.
- Select scoped profiles, discover repository skills, and run independent
  Assistant sessions on separate Git worktrees.
- Schedule strict workspace or project verification every 24 hours or every
  7 days while its trusted workspace is open in VS Code. Review recorded
  results from the automation menu.

## AI providers

- Open **Local Models** under **AI & Models** with Ollama selected. Download a
  recommended tag, manage installed models, and test Assistant tool calling.
  The panel shows connection issues and offers a retry beside the catalog.
  Removing a model requires confirmation, and the active model is protected.
- Connect OpenRouter through browser sign-in or enter an API key in Settings.
- Detect installed Ollama models and select a local model. Cloud options
  include Groq, Gemini, and Cloudflare Workers AI.
- Save provider endpoints, models, and account IDs in User Settings through
  **AI & Models**. If an earlier version used workspace-level provider
  settings, save the connection again in that panel.

## Runtime

Marketplace installs acquire the pinned Workspai CLI 0.84.0 npm runtime on
first use and verify it against the release dependency closure. The extension
ships the corresponding workspace intelligence, Graph, agent-entry, and
lifecycle contracts.

The extension uses updated process-spawning and ZIP dependencies. Workspace
exports write a complete archive before replacing the selected output and
exclude the previous export when the destination is inside the workspace.

```bash
npm install -g workspai@0.84.0
```
