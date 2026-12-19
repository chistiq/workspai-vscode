# Assistant tools and CLI access

Workspai provides two related tool surfaces in VS Code. Their limits are
intentional: the Workspai Assistant can act through the extension's scoped
approval system, while supported VS Code agent sessions can use the extension's
read-only `workspai_*` Language Model Tools and retain their own host tools.

## Workspai Assistant

Assistant supports Ask, Plan, Agent, and Goal modes. Its tool registry is
selected per mode and task, then discoverable through `search-studio-tools`.
The registered Workspai tools cover project and workspace inventory, task
routing, repository instructions, Graph evidence, project command and lifecycle
discovery, CLI help and command catalogs, source search and edits, diagnostics,
code intelligence, terminal work, browser observation, public web, host tools,
Goals, dependency repair, and governed CLI operations.

Agent and Goal can use approved mutation tools. Ask is read-only. Plan prepares
a reviewable plan and does not apply source changes. The model can also discover
and invoke enabled VS Code and MCP tools; each tool's effect tags and the host's
approval behavior remain visible. Workspai's own public `workspai_*` language
model tools are omitted from this list because Assistant has richer native
adapters for those same capabilities.

The pinned CLI is not treated as an unrestricted shell. Assistant uses typed
capabilities for common Workspai operations. Other CLI actions require exact
installed help and a user-approved terminal invocation. Project commands use
structured arguments, project ownership checks, execution policy, and approval
when they may mutate source or affect systems outside the workspace.

## Read-only tools for VS Code agent sessions

When the active VS Code agent host supports extension tools and Workspai is
enabled, its tool picker can make these contributed tools available. This
includes Copilot-harness sessions when the extension's tools are enabled for
that session:

| Tool                           | Purpose                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `workspai_workspace_inventory` | Inspect ownership and registered projects.                                                                    |
| `workspai_graph_search`        | Search, list entities, inspect proof, or follow a Graph path with explicit scope and optional revision guard. |
| `workspai_agent_context`       | Prepare a bounded task route or full context for a project, preserving the original request language.         |
| `workspai_project_agent_entry` | Read the strict canonical agent-grounding receipt.                                                            |
| `workspai_project_commands`    | Discover that project's declared commands and runtime capabilities.                                           |
| `workspai_project_lifecycle`   | Plan the closest manifest-backed check for a project-relative source path.                                    |
| `workspai_cli_commands`        | Search the installed pinned CLI inventory or the bundled versioned catalog.                                   |
| `workspai_cli_help`            | Read help from the pinned CLI for a bounded subcommand path.                                                  |
| `workspai_cli_knowledge`       | Search bounded versioned Workspai documentation and architecture references offline.                          |
| `workspai_create_capabilities` | Read executable Create kits, profiles, and compatible modules without creating anything.                      |

Every project-scoped tool requires a trusted, open filesystem workspace folder.
It does not accept arbitrary disk paths. If a folder owns several projects, the
agent must identify the exact registered project. The tool will not silently
switch to a neighboring project or a default workspace. Unmanaged projects can
still be edited with the host's normal source and language tools.

These public tools are read-only. They do not execute arbitrary CLI commands,
install hooks, adopt projects, edit source, or claim that a host loaded a
configuration. Graph reads may refresh Workspai's derived Graph cache; they do
not mutate project source. Task context preserves multiline requests up to the
CLI's 4096-byte UTF-8 limit. Use Workspai Assistant for actions that require its
approval, checkpoint, and post-change verification path. The availability,
model selection, and invocation behavior of these tools depend on the VS Code
host and the agent extension; registration does not prove that a model selected
or followed them.

The `@workspai` Chat Participant is a separate legacy integration. VS Code
marks Chat Participants as deprecated and unsupported in the Copilot harness.
The API remains available for Local-harness compatibility until that harness is
removed in February 2027. New agent-tool workflows should use the contributed
Language Model Tools described above. See [VS Code's migration guidance](https://code.visualstudio.com/docs/agent-customization/migrate-customizations).

## CLI runtime pin

This extension release pins Workspai CLI `0.86.0` and its integrity-checked npm
package closure. On production activation it acquires that exact release when
the verified copy is not already cached, then reuses the cached runtime. It does
not query npm's moving `latest` tag on every activation. Updating the extension's
verified CLI pin and closure is a release operation.

For `prepare-workspai-task-context`, CLI 0.86.0 returns the bounded capability
packet by default. Assistant validates the mirrored schema, UTF-8 byte budget,
and canonical digest, then uses matching action bindings to prioritize
relevant tools already registered for the selected mode. The packet does not
grant access, authorize effects, or prove that a host tool is available. The
Assistant keeps its full native, VS Code, and enabled MCP tool surfaces; older
compatible CLI versions continue through the route view.
