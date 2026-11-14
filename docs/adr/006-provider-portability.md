# ADR 006: Installed providers, immutable configuration, and usage

The clone-based workspace details below describe the original implementation. [ADR 009](009-managed-worktrees.md) supersedes them with native Git worktrees and runtime-owned setup.

Date: 2026-11-14. Status: implemented; live verification is recorded below separately from protocol tests. Supersedes the Claude and usage milestone limitations in ADR 002.

## Provider boundary

Codex uses its installed app-server protocol. Claude uses `@anthropic-ai/claude-agent-sdk@0.3.325/core` with the installed Claude executable, not the SDK's bundled agent. Native `~/.local/bin/claude` takes precedence over a stale npm/PATH shim; an explicit executable option overrides discovery. This machine has native Claude 2.1.311 and a shadowing older Volta installation. The SDK package remains external to the Electron CJS bundle because it resolves internal ESM chunks relative to itself. Electron's embedded Node 24.22.2 successfully loaded the package in a CJS probe.

Each role starts a fresh session. Bossbench owns durable retries and does not resume a provider transcript with unknown prior billable totals. Runtime process leases persist launch intent before spawning; the synchronous SDK spawn callback is bridged with buffered streams to the asynchronous process manager. Cancellation closes the SDK and awaits owned process-group cleanup. No unknown PID is adopted or signalled. No global preferences or credential files are edited, copied, or imported.

Claude's `default` catalog row supplies `resolvedModel`; Codex supplies its default model and reasoning effort. Resolution validates an explicit selection before sending a prompt. Requested configuration, the frozen resolved selection, and provider-reported actual configuration remain distinct. Claude's catalog does not expose a default effort; absence remains unknown until the CLI reports an applied effort. There is no guessed model or paid fallback. Codex model rerouting makes usage attribution partial and records the reported final model.

## Role confinement

Codex retains read-only boss/reviewer and workspace-write worker/integrator policies with assigned clone/Git/runtime roots. Escalations are declined.

Claude loads user settings so the installed provider can run its own authentication helper. Project/local settings are excluded. A session setting disables hooks and Claude.ai connectors. Strict MCP configuration permits only the in-process Bossbench Git server for writing roles. Read-only roles receive Read/Glob/Grep only; writing roles add Edit/Write. Every enabled file/Git tool has an explicit ask rule and a permission callback. Canonical paths, including nonexistent paths with symlinked parents, must stay inside the assigned workspace or registered runtime roots. Agent configuration, credentials, and Git internals cannot be accessed through file tools. Native agents, arbitrary MCP connectors, Bash, PowerShell, and other command tools are unavailable. There is no permission-bypass mode and no persisted approval update.

Claude has **no native shell capability** in this adapter. User sandbox allowlists merge across settings scopes, so supplying a narrower sandbox object would not safely erase an inherited expansion. Instead, an SDK tool offers only fixed Git status/diff/commit/integration operations in the assigned private clone. Accepted source hashes come from trusted runtime context. The tool invokes argv directly, disables hooks/signing/external diffs/global Git configuration, clears repository-redirection environment variables, and cannot push or select another checkout. Workers choose when to commit; integrators choose when to apply accepted deltas and commit. Project preparation, checks, capture, and preview commands are configured runtime recipes. This capability difference is explicit, rather than silently accepting arbitrary shell execution.

The installed provider retains its native cache/temp environment so its authentication helper can reuse its normal cache. This is distinct from project resources: explicit BOSSBENCH_RUN_* directories remain assigned per attempt, and recipe commands retain isolated temp/cache paths. No helper command or token is extracted. Native SDK process environments are complete replacements, so omitted backend/credential variables are not resurrected from the host. Detection has bounded CLI/control calls and always closes owned discovery processes; optional allowance failure cannot hang board startup.

## Usage and allowance

Codex `thread/tokenUsage/updated.total` replaces previous snapshots. Claude terminal `modelUsage` replaces partial assistant-message usage keyed by unique message ID. Per-model Claude input totals include uncached input plus cache reads and writes; reasoning output is a subset of output, not added twice. Errors/cancellation retain partial usage when reported. A zeroed startup-error payload is unavailable, not a measured free run. Claude `total_cost_usd` is explicitly an estimate in USD, not an account invoice. No cost is invented for Codex or the deterministic sample provider.

Account allowance is a separate machine-local snapshot. Codex `account/rateLimits/read` prefers the multibucket view to avoid duplicating its legacy mirror. Provider percentages, window durations, and reset times are preserved. Claude's feature-detected structured usage control reads plan windows without a model prompt or transcript scan. Its current control response uses named windows; API/cloud modes explicitly return unavailable. Failure preserves the last available snapshot as stale with its original observation time and a new refresh time. Allowance is never inferred from per-run tokens, reset times, or price arithmetic.

## Verification and compatibility

Automated tests use actual mock CLI subprocesses for both transports, enforce permission settings, reject outside paths/model/effort mismatches, test malformed/authentication results, deduplicate usage, preserve stale quota data, and verify cancellation has reaped the owned process. Process-resource tests exercise real local servers and subprocess groups. The opt-in real Claude probe creates only disposable private Git repositories and independently verifies file content, clean commits, read-only review, and integration. A successful auth-status/catalog handshake is reported separately from actual inference access.

Live checks on 2026-11-14 used native Claude 2.1.311 with its existing Bedrock authentication and discovered default model:

| Check | Evidence |
| --- | --- |
| Installed detection/catalog | Native version, concrete default, and supported efforts reported; no guessed model |
| Allowance | Bedrock explicitly unavailable; no fictional subscription balance |
| Worker | Exact sample.txt content, new scoped commit, clean checkout verified independently |
| Reviewer | Structured pass after read-only inspection; HEAD and working tree unchanged |
| Integrator | Accepted full delta applied and committed in a separate disposable clone |
| Actual permissions | Explicit broad allow rules could not bypass mandatory asks: one outside Write denied by the host; one inside Write approved; a supplied startup hook stayed disabled |
| Full runtime/restart | Passed Boss → worker → independent reviewer → configured checks/artifact → accepted integration → verified primary commit → restart Complete; `.bossbench-local/claude-runtime-workflow.json` |

| Provider compatibility | Verified installed version / authentication | Live coverage |
| --- | --- | --- |
| Codex app-server | 0.167.0; existing authenticated installed CLI | Earlier complete M1/M2 flows plus the final three-ticket feature: independent workers, dependency composition, combined review, one primary commit, and four Complete records after restart. `.bossbench-local/real-feature-workflow.json` records the result. |
| Claude Agent SDK / installed CLI | SDK 0.3.325 / CLI 2.1.311; existing Bedrock authentication | Verified worker, independent reviewer, integration, adversarial permissions, and the complete runtime/restart workflow. |

Both live providers used a model resolved from their installed catalog. The full Claude runtime smoke explicitly selected the catalog-supported low effort after a shorter native-default-effort attempt reached its smoke deadline; this did not change application defaults or substitute a model.

The full Claude flow also exercised recovery from upstream HTTP 503 responses. Its first integration attempt reached the bounded smoke deadline; the accepted result was preserved, process/group shutdown was verified, and exactly one integration-only retry succeeded with the same model and effort. Passed planning, work, and review were retained. The resulting primary commit was `c0c78294`; restart preserved Complete. The smoke supports `BOSSBENCH_CLAUDE_RESUME_DIR` so future transient failures preserve accepted evidence without repeating those roles.

The final read-only compatibility receipt, `.bossbench-local/provider-compatibility.json`, reports both installed providers ready, one provider-reported Codex account window available, and Claude Bedrock plan allowance unavailable. `.bossbench-local/claude-permission-probe.json` records the native permission test.

The permission probe is a real bounded native inference test because this machine's managed provider configuration did not support redirecting a synthetic test to a local API. Its files and hook marker were disposable; global provider settings were not modified. Earlier excluded-settings runs exposed unusable native helper authentication and hit their bounded deadlines; the final supported user-authentication path above passed.

Primary compatibility references: [Codex App Server](https://learn.chatgpt.com/docs/app-server), [Claude TypeScript SDK](https://code.claude.com/docs/en/agent-sdk/typescript), [permission callbacks](https://code.claude.com/docs/en/agent-sdk/user-input), [settings merge rules](https://code.claude.com/docs/en/settings), [sandbox limits](https://code.claude.com/docs/en/sandboxing), [usage accounting](https://code.claude.com/docs/en/agent-sdk/cost-tracking), and [authentication conditions](https://code.claude.com/docs/en/legal-and-compliance). The installed generated Codex schema and pinned SDK declarations are the tested wire/type authorities when current documentation is ahead of the local CLI.
