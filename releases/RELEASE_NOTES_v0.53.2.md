<!-- workspai-release-announcement
{
  "productId": "workspai-vscode",
  "headline": "Update Workspai VS Code to CLI 0.86.2",
  "summary": "Ship the current verified CLI runtime, synchronized contracts, and Assistant knowledge with JSON-only task routing.",
  "highlights": [
    { "icon": "📦", "text": "Bundle the integrity-verified Workspai CLI 0.86.2 closure" },
    { "icon": "🧭", "text": "Use the published JSON-only task-context contract" },
    { "icon": "🧪", "text": "Validate scoped capability packets against synchronized schemas" }
  ]
}
-->

# Workspai VS Code v0.53.2

Prepared December 24, 2026. **Publication status: Prepared for publication.**

This patch updates the extension's pinned Workspai CLI from 0.86.0 to 0.86.2.
It refreshes the official npm package closure, mirrored CLI contracts, and the
22-document Assistant knowledge snapshot. The compatibility floor remains CLI
0.80.0 or newer.

This release is validated against Workspai CLI 0.86.2. Workspai CLI 0.80.0 or newer remains compatible.

## Task context and contracts

- Assistant continues to send the full request through bounded UTF-8 stdin and
  requests the task-scoped capability packet for the exact selected project.
- The extension validates the returned contract schema, scope, byte budget, and
  digest before using task-relevant descriptors to prioritize existing tools.
- CLI 0.86.2 reports the exact final serialized byte count for the capability
  packet. The extension independently measures the response and requires an
  exact match; older supported CLI versions retain only the narrowly recognized
  self-referential undercount exception, and actual overflow is rejected.
- CLI 0.86.2 defines `agent context` as JSON-only and documents its bounded
  task, hints, project, workspace, host, view, limit, byte-budget, refresh, and
  strict options. The extension's existing structured response handling now
  runs against this published contract and package.
- `project commands --help` and `-h` remain routed to the registered command
  help in the pinned CLI. This does not grant commands new execution authority.

## Model and tool boundaries

The extension supports VS Code Language Model providers and configured
OpenAI-compatible or Anthropic endpoints. Native tool calling is preferred;
when an endpoint rejects that transport, the Assistant can use its bounded JSON
tool protocol. Tool inputs are validated and executed by the extension's
registered tools, with the current project scope and approval checks. Models
are not equivalent: provider/model tool support, vision, quotas, context size,
and reliability vary. A text-only or noncompliant model may fail to select a
tool; the extension reports the result and does not claim that every model can
complete every task. Configured fallback models are used only by the existing
provider/session fallback rules and are reported as fallback use.

Each Agent request now starts with a model-capability preflight receipt. It
reports only host-advertised tool support, image input, and input-token limits;
providers without portable capability metadata stay explicitly unknown. The
preflight makes no test request and does not claim to know remaining quota.
Immediately before each send, the extension uses the selected VS Code model's
`countTokens` API when available to estimate the final messages and native tool
definitions. It compares that estimate with the advertised limit, keeps a
safety margin, and skips an over-budget candidate before making a provider
request. If another configured candidate can fit, normal fallback can continue;
otherwise the compact-context recovery can retry. Tokenizer failure stays
unknown and leaves the provider response authoritative.
After a response, the timeline records the actual provider/model, fallback,
native or JSON tool transport, and token usage source. Unknown capabilities
remain visible while runtime adapters continue to negotiate supported
transports.

Task-context routing preserves the user's original text through bounded UTF-8
stdin. Focused coverage exercises Persian, Arabic, Japanese, and English input;
the route remains project-scoped for each language.

Copilot's harness exposes a much broader VS Code-native tool ecosystem,
subagents, and host integrations. Workspai keeps its own scoped Assistant and
also contributes read-only Workspai tools to compatible VS Code agent hosts.
The two experiences are not feature-identical; host tools and MCP tools remain
available when the active host and settings expose them.

## Validation

Release checks cover CLI release-policy and npm-closure parity, shared contract
parity, Assistant knowledge integrity, focused task-context routing tests, AI
provider tool-action tests, typecheck, and packaging. Publication remains
pending until the complete release gate passes and the Marketplace release is
made.

## Install

The extension bundles the pinned CLI. For separate terminal use:

```bash
  npm install -g workspai@0.86.2
```
