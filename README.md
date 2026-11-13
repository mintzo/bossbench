# Bossbench

Bossbench is a local macOS workspace for directing coding agents. Describe an outcome to Boss, answer a necessary question, and let a worker prepare a result. Complete accepts the selected result and delegates a verified commit to the project's primary branch.

The first two milestones provide a complete task workflow and parallel execution with dependencies. The implementation uses Electron, React, TypeScript, a separate local runtime, repository-owned records, SQLite operational state, and isolated worker clones.

## Run locally

Use Node.js 22.13 or newer, npm 10 or newer, Git, and an installed/authenticated Codex CLI for real agent work. The deterministic sample provider works without a model account.

```sh
npm ci
npm run dev
```

Run these commands from this repository. Its `.npmrc` selects the public registry at `https://registry.npmjs.org/`, overriding the default registry in your user/global npm configuration for this project only. Your machine's work registry configuration stays unchanged. Dependencies are pinned in `package-lock.json`; use `npm install` when adding or updating dependencies. If you previously installed with pnpm, `npm ci` replaces the old `node_modules` automatically.

Electron downloads its binary on first use. If that download needs to be completed explicitly, run `node node_modules/electron/install.js`.

In the application, create a sample project and choose the sample provider for a repeatable demonstration, or Codex for a real agent. Try: “Add a newsletter signup with an accent color. Ask me which color to use.” Answer the question, then use Complete on the result card. Opening the result first is optional.

You can also connect an existing committed Git repository. The sample provider is restricted to sample repositories. Bossbench detects common npm test/build scripts; reusable preparation, checking, and preview recipes are accepted by the runtime connection API. The sample has a built-in preview recipe. Full recipe editing and broader automatic preview discovery are later work.

## Build and verify

```sh
npm run typecheck
npm test
npm run build
npm start
npm run demo
npm run smoke:real
npm run demo:m2
npm run smoke:m2-real
```

`demo` runs the whole workflow with a deterministic agent and real Git operations. `smoke:real` uses the installed Codex connection and consumes account usage. Both create disposable sample repositories, exercise a question and restart, complete without opening evidence, verify the primary commit, and restart again. Reports are written under `.bossbench-local/`.

`demo:m2` and `smoke:m2-real` run two independent tickets concurrently, then complete them through the repository's integration queue. A third ticket waits for both verified completions, reads their applied changes, and produces a combined result. The scripts verify separate workspaces, writable data directories and healthy preview ports, exact final contents, and restart recovery. The real smoke uses Codex account usage.

The desktop smoke script runs against its own temporary application data:

```sh
npm run build
node --import tsx scripts/ui-smoke.ts
npm run smoke:m2-ui
```

Tests use temporary repositories and fake provider processes; the standard test suite does not call a model. SQLite may print an experimental-API warning under some supported Node versions.

## Implemented behavior

- Multiple project connections, Boss/Add task conversations, backlog, board, task details, questions, result cards, and project settings.
- Durable planning, automatic delegation after answers, independent review runs, written results, configured checks, and sample web previews.
- Dependency selection, cycle rejection, shared-resource keys, and durable queue reasons. Dependencies become eligible after accepted results are verified on the primary branch.
- Fair scheduling across projects with configurable project, global, and provider limits. Defaults allow two jobs per project and four globally; each job runs its Boss, worker, and reviewer sequentially within one slot.
- Codex app-server integration with model discovery, structured output, cancellation, measured token usage when available, and explicit permission boundaries.
- Separate worker clones with no source remote. Agents create their commits; the runtime validates and publishes accepted candidates.
- Direct Complete, Applying progress, clean-checkout publication, dirty-checkout blockers, retry, and reconciliation of a commit applied before its receipt was saved.
- A separate `bossbench/state` branch containing portable task records and readable results. Local SQLite stores project locations; preview processes and URLs are transient.
- Isolated preview windows without the application's privileged bridge, Node integration, or provider credentials.
- Separate per-attempt data, temporary, browser and cache directories; owned child-process cleanup; preview port leases and readiness checks; conservative recovery of unknown previous processes.

To try dependencies in the desktop, add two independent tasks to Backlog, then add a third and select both under its dependencies. Start all three. The third shows its waiting reason until both prerequisite results are completed. Concurrency settings are in Project settings. Shared-resource keys serialize execution and integration jobs that access the same external mutable resource; preview recipes must use their separately assigned runtime directories.

## Current boundaries

The complete workflow is available with Codex and the sample provider. Claude is detected but explicitly unavailable in this build; its full adapter remains a later milestone. Provider permission requests requiring expanded authority are declined and reported; the application does not silently bypass agent sandboxes. Workers cannot access the network in this initial provider configuration.

Integrations run one at a time per repository. When primary advances, an accepted patch may still integrate if it applies cleanly, the candidate exactly preserves that patch, configured checks pass, and a fresh independent review passes. Conflicts or changed behavior require a fresh result and acceptance. Automatic conflict reconciliation is not implemented yet. A dirty primary checkout is never stashed, reset, or committed by Bossbench.

Each task currently has one ticket, with explicit dependencies between tasks. Automatic Boss decomposition, combined multi-ticket previews, retained binary evidence, archive/export/restore controls, complete usage/account allowance panels, and signed distribution remain on the implementation plan. Human inspection is optional, but configured checks and stable results are required. This build is intended for local development and sample testing, not a claim that every first-release requirement is finished.

Only the runtime writes task metadata. A state branch local to one repository does not automatically travel with a clone or remote; preserve the original repository until export/remote synchronization is implemented. An interrupted publication lock is reported for recovery rather than automatically deleted. Read the storage decision before manually recovering such a lock.

## Source layout

- `apps/desktop`: Electron shell, preload bridge, isolated previews, utility-process host.
- `packages/contracts` and `packages/domain`: shared types, schema validation, state invariants.
- `packages/runtime`: durable workflow orchestration, local registry, checks, previews, recovery.
- `packages/git` and `packages/records`: isolated clones, guarded publication, repository records.
- `packages/providers`: Codex, deterministic sample provider, and Claude availability detection.
- `packages/processes`: writable resource leases, owned subprocesses, preview ports and recovery manifests.
- `packages/ui`: reusable web interface.
- `tests/scenarios`: workflow and failure-recovery tests using real Git repositories.

See `docs/adr/` for implementation decisions.
