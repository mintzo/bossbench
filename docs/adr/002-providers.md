# ADR 002: Local provider integration

The clone-based workspace details below describe the original implementation. [ADR 009](009-managed-worktrees.md) supersedes them with native Git worktrees and runtime-owned setup.

Date: 2026-11-13. Status: M1 implementation; individual real-worker probe passed, complete runtime workflow verified separately.

Bossbench owns task lifecycle and Git publication. Each run uses a separate provider session and the requested project/task settings; adapters do not modify global provider configuration or read credential files. Native provider subagents are not the ticket scheduler. Missing planning requirements return a structured question so the runtime can persist it and restart planning with the answer.

## Codex

Use the installed `codex app-server --listen stdio://` process. The local CLI inspected during implementation was 0.167.0. The adapter initializes JSON-RPC, discovers the model catalog, checks model/effort compatibility, creates an ephemeral thread, and streams one turn with its output schema. Every retry is a new run; M1 does not advertise native session resumption. Only provider-reported usage is shown; repeated cumulative totals replace earlier totals. Cost and account allowance are unavailable in this milestone.

Boss and reviewer use read-only policies. Worker and integrator use workspace-write with explicit assigned clone and Git-directory roots, network disabled, and user-routed approvals. Escalation requests are denied, unknown server requests rejected, and cancellation interrupts/terminates the owned process. This policy must pass the real Git commit probe; denial must remain a visible failure rather than be bypassed. The source checkout is never added to writable roots. Local provider configuration or managed policy may further restrict execution.

The adapter uses supported app-server lifecycle, discovery, output-schema, and event interfaces. The installed generated schema is the compatibility authority when it differs from newer documentation. See [Codex App Server](https://learn.chatgpt.com/docs/app-server).

## Claude Code feasibility

Read-only detection found Claude Code 2.1.311. Its CLI supports structured streaming and session configuration. The TypeScript Agent SDK supports selecting an installed executable, model/effort discovery, and optional structured usage reporting. A later adapter must pin and test a compatible SDK/CLI pair. [SDK reference](https://code.claude.com/docs/en/agent-sdk/typescript)

SDK permission/question callbacks provide the intended intervention mechanism. The harness must preserve questions durably and treat replayed callbacks idempotently. [User input](https://code.claude.com/docs/en/agent-sdk/user-input)

The supported authentication mode must be explicit: running an unmodified per-user CLI and shipping an SDK-backed product have distinct documented conditions. Bossbench will not collect, store, or intermediate provider session tokens, and does not promise subscription-funded SDK usage. [Authentication conditions](https://code.claude.com/docs/en/legal-and-compliance)

M1 lists Claude as installed when found but unavailable for execution, with an explanatory message. It never substitutes a fake result for Claude work. Both real providers remain a first-release requirement after M1.

## Sample provider

The fake provider is explicitly labeled for samples. It performs real scoped file edits and Git commits in disposable repositories, prepares usable written results, asks a deterministic color question, and integrates the complete accepted source delta into a separate candidate. It requires `context.sampleProject === true` for writing roles and does not report fabricated usage. Its reviewer validates the sample markup only; required project checks and behavioral tests are separate evidence.

## Remaining compatibility work

Real macOS app launch must exercise binary discovery outside a terminal PATH; complete installed-provider planning/worker/reviewer/integrator flow; lost-auth failure; interrupted run cleanup; unavailable model/effort handling; and schema drift. Tests use a real JSON-RPC mock subprocess for denial, structured results, cancellation, and usage replay. Provider results are candidates until the runtime validates checks, evidence, and Git state.

## M1 probe evidence

On 2026-11-13, `node --import tsx packages/providers/test/real-probe.ts` detected the installed Codex connection, discovered eight catalog models, and selected the advertised default without a hard-coded model. A workspace-write worker changed one file in a disposable repository and committed it. Independent checks verified the exact new file contents, a changed HEAD, and a clean checkout. Explicit writable roots for the clone and its `.git` directory permitted the scoped commit without an escalation request from the provider. Structured output and measured token usage were received; no monetary cost was invented. The fixture was removed after verification.

The outer development sandbox initially prevented app-server from initializing its normal local SQLite session store. The same authorized probe passed with reviewed host access to the installed provider. This did not change the worker sandbox, approve an agent escalation, change provider preferences, or copy credentials. It is separate from the normal packaged application's OS access.
