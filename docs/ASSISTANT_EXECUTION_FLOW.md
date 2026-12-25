# Workspai Assistant execution flow

This flow describes how a request moves through the Workspai Assistant in the
VS Code extension. The model proposes an action. The extension owns project
scope, tool authorization, execution, evidence, and the final completion gate.

```mermaid
flowchart TD
  U([User submits a request]) --> S[Create or resume a durable Studio session]
  S --> B[Bind mode, execution policy, request ID, target, and budgets]
  B --> C{Is the project or workspace scope exact?}
  C -- No --> R[Inspect workspace and projects; ask the user to select or clarify when needed]
  R --> C
  C -- Yes --> A{Does this trusted autonomous workspace task qualify for automatic CLI routing?}

  A -- Yes --> CLI[Send the original UTF-8 task to pinned Workspai CLI 0.86.2]
  CLI --> V[Validate route or capability packet schema, project binding, byte budget, and digest]
  V --> E[Use route and Graph evidence to rank relevant registered tools]
  A -- No --> N[Keep the selected scope and request; use native context or request CLI context through the live catalog]
  N --> E

  E --> P[Assess selected model once for this user request]
  P --> P1[Record advertised tool, image, and input-limit facts; keep unavailable facts unknown]
  P1 --> T[Select tools allowed by mode and current execution policy]
  T --> D{Are useful tool schemas deferred or host/MCP tools needed?}
  D -- Yes --> D1[Discover with search-studio-tools or list-host-tools]
  D1 --> D2[Load the selected schema; discovery does not execute or authorize it]
  D2 --> T
  D -- No --> M[Build the model turn from the task, scoped evidence, causal results, and available schemas]

  M --> MB{Is a safe turn, provider request, and token budget available?}
  MB -- No --> PAUSE([Allow only incomplete outcome delivery or pause with obligations open])
  MB -- Yes --> K{Can the selected model measure this request and advertise an input limit?}
  K -- Yes --> K1[Count final messages and native tool definitions; reserve safety margin]
  K1 --> F{Does the request fit?}
  F -- No --> FB[Try another configured model that fits]
  FB -- Found --> SEND[Send with native tool transport preferred]
  FB -- None --> CR{Is the one compact-context retry still available?}
  F -- Yes --> SEND
  K -- No --> SEND
  SEND --> H{What did the provider report?}
  H -- Native tools accepted --> O[Receive model action]
  H -- Native tools unsupported --> J[Retry with bounded JSON tool transport and remeasure when possible]
  J --> O
  H -- Context limit --> CR
  H -- Quota or provider failure --> PF{Is another configured model available?}
  PF -- Yes --> FB
  PF -- No --> ENDPROV([Return an incomplete provider error; do not claim completion])
  CR -- No --> ENDCTX([Stop and report that the request still exceeds the context budget])
  CR -- Yes --> CP[Compact older history; retain current task and causal evidence]
  CP --> K2{Can the compact request be measured against an advertised limit?}
  K2 -- Yes --> K3[Measure the compact request and native tool definitions]
  K3 --> F2{Does the compact request fit?}
  F2 -- No --> ENDCTX
  F2 -- Yes --> SENDC[Send the compact request]
  K2 -- No --> SENDC
  SENDC --> H2{Did the retry succeed?}
  H2 -- Yes --> O
  H2 -- No --> ENDPROV

  O --> Q{Is the response a valid action in the current tool set?}
  Q -- No --> Q1[Reject before dispatch; retry from the latest observation]
  Q1 --> Q2{Protocol retries exhausted?}
  Q2 -- No --> M
  Q2 -- Yes --> ENDERR([Stop with a clear protocol failure; no invalid action ran])
  Q -- Yes --> Z{Action type}

  Z -- Ask user --> ASK[Show a blocking clarification and wait for the user's answer]
  ASK --> OBS[Append the answer as a new session observation]
  OBS --> M
  Z -- Report incomplete --> REPORT([Return findings, blocker, and next steps; do not mark complete])
  Z -- Complete --> G{Does the mode-specific completion gate pass?}
  G -- No --> G1[Keep the obligation open and return the blocker to the session]
  G1 --> M
  G -- Yes --> DONE([Record session.completed with the actual outcome and evidence])

  Z -- Call tool --> AUTH[Resolve the exact registered tool and validate its input and current scope]
  AUTH --> PERM{Is this action allowed without user confirmation?}
  PERM -- No --> AP[Present the exact operation and approval fingerprint]
  AP --> DEC{Did the user approve that exact operation?}
  DEC -- No --> DENY[Record rejection or cancellation; do not execute the tool]
  DENY --> OBS2[Return the refusal as an observation]
  OBS2 --> M
  DEC -- Yes --> RUN[Execute once with the approved scope and cancellation signal]
  PERM -- Yes --> RUN
  RUN --> REC[Record progress, result, failure, effects, and verification obligations]
  REC --> M

  U -. User cancels at any active step .-> CANCEL([Cancel the session; do not claim completion])
```

## What the flow guarantees

- Project scope and the current mode are resolved by the extension. A model
  response cannot grant itself access to another project or workspace.
- Tool discovery returns names and schemas. It does not run the tool, approve an
  effect, or prove that a host loaded a customization.
- The extension validates the selected tool against its live registry and
  applies its risk, scope, permission, and approval rules before execution.
- Tool results become bounded session observations. The model receives those
  observations on the next turn instead of being trusted to invent execution
  results.
- Ask and Plan retain their read-only and planning contracts. Agent and Goal
  can make approved changes; their completion gates keep applicable review,
  verification, and task-acceptance obligations open until evidence satisfies
  them.
- Model capability and quota claims are evidence-based. If the host or provider
  does not advertise a capability, it stays unknown. The extension does not
  infer remaining provider quota before a request.
- When `countTokens` and `maxInputTokens` are available, the extension checks
  the final request before sending. The count is an estimate, not the provider's
  billing record. If counting is unavailable, the provider response determines
  whether the context fits.

## Implementation anchors

- [Session lifecycle, budgets, and completion gates](../src/core/studioAgentSession.ts)
- [Prompt assembly, model action protocol, and compact-context retry](../src/core/studioAgentModelProtocol.ts)
- [Model request sizing, transport negotiation, and model fallback](../src/core/aiService.ts)
- [Workspai task-context and guarded tool adapters](../src/core/studioAgentWorkspaiTools.ts)
- [Deferred Workspai tool discovery](../src/core/studioToolDiscovery.ts)
- [Assistant tool and CLI boundaries](./ASSISTANT_TOOLS.md)
