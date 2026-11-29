# Bossbench guide

[Back to the project overview](../README.md)

[Run locally](#run-locally) · [Themes](#appearance-and-json-themes) · [Build and verify](#build-and-verify) · [Task workflows](#implemented-behavior) · [Timing](#small-tasks-and-timing) · [Project setup](#worktrees-and-project-setup) · [Limitations](#current-boundaries) · [Source layout](#source-layout)

## Run locally

Use a supported Node LTS release (22.13+, 24, or 26), npm 10 or newer, Git, and an installed/authenticated agent for real work. The deterministic sample provider works without a model account.

```sh
npm ci
npm run dev
```

Run these commands from this repository. Its `.npmrc` selects the public registry at `https://registry.npmjs.org/`, overriding the default registry in your user/global npm configuration for this project only. Your machine's work registry configuration stays unchanged. Dependencies are pinned in `package-lock.json`; use `npm install` when adding or updating dependencies. If you previously installed with pnpm, `npm ci` replaces the old `node_modules` automatically.

Electron downloads its binary on first use. If that download needs to be completed explicitly, run `node node_modules/electron/install.js`.

In the application, create a sample project and choose the sample provider for a repeatable demonstration, or an available Codex or Claude connection for a real agent. Try: “Add a newsletter signup with an accent color. Ask me which color to use.” Answer the question, then use Complete on the result card. Opening the result first is optional.

**Talk to Boss** opens a resizable panel beside the board. Opening a linked task keeps the conversation visible alongside its details. Open **Ask Boss** on any task to resume its conversation, or use the notification beside Boss in the header to review a worker’s question. You can answer the worker there. **Conversation history** searches project, task, and decision conversations. **New conversation** starts a project discussion with access to saved decisions and current task state.

In the composer, **Add context** or type `@` to reference tasks, worker runs, project files, and decisions. Boss reads source files at the committed primary revision and text artifacts from saved task results. Ask for a briefing, create work, edit a backlog brief, or coordinate dependencies. Execution cards show the actions Boss actually takes and link to the affected tasks. Edits to a task can be undone while the revision still matches. Boss previews consequential project requirements, archival, and bulk cancellations for approval. The **Activity** tab brings recorded Boss actions and worker updates together. Conversations and their execution records travel with the project.

You can also connect an existing committed Git repository. The sample provider is restricted to sample repositories. Bossbench detects common npm test/build scripts. Project settings let you edit preparation, checking, preview, and evidence-capture recipes with explicit commands and arguments. The sample has a built-in preview recipe. New tasks start automatically from the latest local commit on the project’s primary branch (main by default). Uncommitted edits stay in your checkout.

In **Project settings → Agents**, choose the provider, model, and effort for **Boss** conversations, **Planning** and independent review, and **Coding** and integration. Each role can use the project default. A task-specific agent choice applies to all of that task’s runs.

While a task or Boss chat is running, Bossbench keeps your Mac awake in the background. The display can turn off, and you can still choose Sleep from the Apple menu. Normal idle sleep resumes when the last job finishes or pauses for your input.

Task review leads with the outcome: inline screenshots or recordings, an interactive preview of the changed view, downloadable deliverables, and concrete things to inspect. Written tasks show the actual written result. Implementation notes, checks, and included ticket revisions are collapsed under **Implementation and verification**. Combined tasks prepare one coherent review of the assembled outcome instead of joining ticket reports. Results without a reviewable example offer **Prepare review** while awaiting acceptance; this creates a new revision and preserves the original evidence.

Workers return a structured `presentation` alongside their result. It identifies the review kind, instructions, labeled artifact paths, and optionally a task-specific preview command/route and capture commands. The independent reviewer inspects this handoff before Bossbench runs capture commands in the prepared worktree. Captures receive the managed `BOSSBENCH_PREVIEW_URL` when a preview exists, must leave tracked source unchanged, and use the same process ownership, timeout, cancellation, and artifact limits as project recipes. These are scoped result-presentation commands, separate from configured verification checks. The preview command and route are retained with the result so earlier revisions reopen the right example. Media is read from integrity-checked retained bytes, never arbitrary filesystem paths. Missing visual tooling or access is shown as a review limitation rather than a passing visual check.

Review-only code is retained separately from the application changes. Workers commit the application and genuine regression tests first and return that SHA as `applicationCommit`, then commit any preview pages, fixture wiring, capture scripts, and review-media ignore rules as a descendant review snapshot. The runtime records `sourceCommit` for application integration and `reviewSourceCommit` for previews. Checks and independent review run against the clean application checkout; captures and historical previews use the review snapshot. Completion and delegated assembly apply only the application delta. Both snapshots survive archive/export/import, while media stays on `bossbench/state`. Preview material is retained for later review, not merged and then deleted. Publication validates the recorded application boundary. Historical previews remain readable without a separate migration workflow.

## Appearance and JSON themes

Open **Appearance** in the sidebar. **System** follows the computer’s light or dark appearance and switches live. **Light** and **Dark** keep the selected mode until you change it. Each mode remembers its own theme across projects and restarts.

Light themes include Classic, [Evergreen](../packages/ui/src/themes/evergreen.json), and [Sandstone](../packages/ui/src/themes/sandstone.json). Dark mode starts with [Midnight](../packages/ui/src/themes/midnight.json).

Choose **Save theme JSON** for an editable copy of the current palette. Edit the file and choose **Import theme JSON** to apply it. Importing selects the theme’s mode so you can see the result immediately. Select **System** again to resume automatic switching. Reuse a theme’s ID to update it in place, or choose a new ID to add another theme.

A theme can override individual colors. Omitted colors come from Classic or Midnight according to the scheme. Use six-digit hex values and a lowercase ID containing letters, digits, or hyphens. The exported file lists all supported color keys.

```json
{
  "id": "my-ocean",
  "name": "Ocean",
  "scheme": "dark",
  "colors": {
    "accent": "#87dbed",
    "sidebar": "#10282e"
  }
}
```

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
npm run demo:milestones
npm run smoke:feature-real
npm run smoke:claude-real
```

`demo` runs the whole workflow with a deterministic agent and real Git operations. `smoke:real` uses the installed Codex connection and consumes account usage. Both create disposable sample repositories, exercise a question and restart, complete without opening evidence, verify the primary commit, and restart again. Reports are written under `.bossbench-local/`.

`demo:m2` and `smoke:m2-real` run two independent tickets concurrently, then complete them through the repository's integration queue. A third ticket waits for both verified completions, reads their applied changes, and produces a combined result. The scripts verify separate workspaces, writable data directories and healthy preview ports, exact final contents, and restart recovery. The real smoke uses Codex account usage.

`demo:milestones` exercises Boss-created delegated tickets and combined evidence, prerequisite feedback and downstream regeneration, one accepted feature integration, written-result revisions, retained binary-safe artifacts, archive, export/import after removing the original repository and local state, restored previews, and restart.

`smoke:feature-real` proves a Boss-delegated three-ticket feature with real Codex, isolated prerequisite assembly, a combined result, one accepted integration commit, and restart. `smoke:claude-real` runs planning, implementation, independent review, direct completion, artifact capture, and restart with installed Claude authentication. These opt-in commands consume account usage. Provider versions, authentication modes, and tool boundaries are recorded in [ADR 006](adr/006-provider-portability.md).

The desktop smoke script runs against its own temporary application data:

```sh
npm run build
node --import tsx scripts/ui-smoke.ts
npm run smoke:m2-ui
npm run smoke:m3-ui
npm run smoke:m5-ui
npm run smoke:boss-chat-ui
npm run smoke:activity-ui
npm run smoke:appearance-ui
npm run smoke:task-interactions-ui
npm run smoke:project-order-ui
```

Tests use temporary repositories and fake provider processes; the standard test suite does not call a model. SQLite may print an experimental-API warning under some supported Node versions.

For faster feedback while developing:

```sh
npm run test:quick         # Type checking followed by unit tests; suitable for a fast Bossbench check
npm run test:unit          # UI, domain, security, and other in-memory tests
npm run test:watch         # Watch the unit tests affected by edits
npm run test:changed       # Tests affected by uncommitted changes (may include integration tests)
npm test -- packages/runtime/src/chat.test.ts  # One test file
```

`npm test` still runs every test. `npm run test:integration` runs just the Git, subprocess, persistence, and workflow tests. The full suite keeps two workers: higher concurrency can cause contention and timeout failures in the Git/process fixtures. Run the full suite before merging changes; affected-test selection cannot detect every fixture or subprocess dependency.

`smoke:boss-chat-ui` checks ordinary conversation without tasks, saved context after restart, linked backlog creation, and the separate Add task form in Electron. `smoke:boss-chat-real` checks those conversation semantics with installed Codex and sends an explicit report request through the normal worker/reviewer workflow. Set `BOSSBENCH_CHAT_PROVIDER=claude` for the native Claude discussion/backlog probe. Real-provider smoke commands consume account usage. See [the project-conversation decision](adr/008-project-conversation.md).

`smoke:activity-ui` uses the deterministic sample to check collapsed activity, keyboard access, live setup/check commands, and completion. It runs with an isolated desktop profile and makes no model requests.

`smoke:task-interactions-ui` checks whole-card opening, drawer dismissal, action-button isolation, menu dismissal, keyboard access, and drag/drop completion in an isolated desktop profile. Set `BOSSBENCH_VERIFY_NATIVE_CLOSE=1` to also pause for a native mouse click on the task drawer’s X; this checks macOS hit testing over the window drag region, which DOM clicks alone cannot verify.

## Implemented behavior

- Multiple project connections, persistent Boss chat, direct Add task, backlog, board, task details, questions, result cards, and project settings.
- Drag projects in the sidebar to change their order. An insertion line shows the destination, and the order is saved locally across restarts. Reordering keeps the current project selected; keyboard users can focus a project and press Alt+Up or Alt+Down.
- **Move to backlog** in an in-progress ticket's menu or details stops its work and retains saved progress. Use **Start task** to resume later. Moving a delegated outcome also pauses its unfinished tickets; accepted results already being applied must finish or recover first.
- Drag tickets from **Backlog** to **In progress** to start them, from **In progress** or eligible **Needs attention** tickets to **Backlog** to pause them, and from **Ready for review** to **Complete** to accept and apply a result. Available destination columns highlight while dragging.
- Optional **View activity** on ticket cards and task details shows current agent/tool actions, local setup/check commands, elapsed time, and the last reported update. It stays collapsed until opened and uses existing events without extra model calls or tokens. The bounded recent-activity feed lives only in memory and resets on restart; durable task history remains available separately.
- Durable planning, automatic delegation after answers, independent review runs, written results, configured checks, and sample web previews.
- Boss-created ticket graphs with isolated prerequisite assembly and one combined result. Accepting the combined result explicitly accepts its listed current ticket revisions; source changes reach primary only after verified completion.
- Immutable result history, feedback, downstream evidence invalidation, historical previews, and new acceptance when a reconciled result changes.
- Dependency selection, cycle rejection, shared-resource keys, and durable queue reasons. External dependencies require verified completion; internal feature dependencies can use reviewed sibling revisions in an isolated workspace.
- Fair scheduling across projects with configurable project, global, and provider limits. Defaults allow two jobs per project and four globally; each job runs its Boss, worker, and reviewer sequentially within one slot.
- Codex app-server and installed Claude Agent SDK adapters, provider/model/effort discovery, immutable requested and actual run settings, structured output, cancellation, and explicit permission boundaries.
- Task and project consumption, retained archived usage, model breakdowns, and separately scoped account-limit windows with unavailable/stale states.
- Detached Git worktrees attached directly to the selected repository for tasks, Boss chat, assembly, integration, and previews. Agents create their commits; the runtime validates and publishes accepted candidates.
- Direct Complete, Applying progress, clean-checkout publication, dirty-checkout blockers, retry, and reconciliation of a commit applied before its receipt was saved.
- A separate `bossbench/state` branch containing portable task records and readable results. Local SQLite stores project locations; preview processes and URLs are transient.
- Isolated preview windows without the application's privileged bridge, Node integration, or provider credentials.
- Separate per-attempt data, temporary, browser and cache directories; owned child-process cleanup; preview port leases and readiness checks; conservative recovery of unknown previous processes.
- Repository-retained artifacts with size limits and integrity checks, outcome-family archival/restoration, version migration, and self-contained project bundles.

To try dependencies in the desktop, add two independent tasks to Backlog, then add a third and select both under its dependencies. Start all three. The third shows its waiting reason until both prerequisite results are completed. Concurrency settings are in Project settings. Shared-resource keys serialize execution and integration jobs that access the same external mutable resource; preview recipes must use their separately assigned runtime directories.

## Small tasks and timing

Small changes default to one worker that owns implementation and focused regression tests, followed by configured checks and an independent review. Planning avoids separate state/UI/testing tickets. A serial ticket chain without a stated isolation benefit or explicit resource locks is folded into one task while retaining its requirements. Delegation remains available for independent work or substantial deliverables with a concrete justification; declared resource locks remain enforced by the scheduler.

Planning receives the configured checks and browser capabilities. An unconfigured browser smoke is not automatically made a required gate. Configured checks remain required, and any pending manual verification is reported honestly. Reviewers use supplied check evidence and rerun checks to investigate concrete concerns rather than routinely duplicating them.

Codex workers retain a local session for the same task, worktree, and resolved provider/model/effort across repairs and restarts. Reviewers always start independently. A different worktree or configuration starts a new worker session. Missing provider sessions fall back to the saved files; provider/access failures still require recovery. Older ephemeral sessions cannot be resumed retroactively. These local provider histories are not included in project exports. Other providers continue using their existing run behavior. Resumed Codex token counts exclude earlier turns; usage is marked unavailable if an interrupted receipt leaves the previous total unknown.

Open **Intelligence** in task details to explore tokens or execution time by agent role or individual run. Selecting a run on the timeline opens its Activity history. Selecting a runtime command opens its timing and available output. Boss insights use recorded telemetry. **Analyze with Boss** requests a deeper analysis in the task conversation.

Time diagnostics show wall time, combined agent time, overlapping runs, blocked time across delegated tickets, review waits, and time to first result. Combined agent time includes tools run inside agents. Runtime commands have their own measurements. Time to first result includes backlog and recovery waits and stops when the first result becomes ready. Stage transitions and command timings survive restarts. Missing measurements from older tasks and interrupted commands are labeled in the dashboard.

## Worktrees and project setup

Bossbench uses `git worktree add --detach` directly on your repository. It does not clone projects or fetch task commits between repositories. Git shares commit objects and maintains each worktree's separate HEAD and index. Your branches, remotes, and repository configuration stay unchanged until an accepted result is published through the existing guarded completion flow.

Task worktrees are reused across retries, restarts, and revision feedback when their primary base and prerequisite results still match. Retry resumes saved stages: a completed plan is reused, a committed implementation proceeds directly to verification, and successful checks and review are retained. An interrupted worker continues its partial files in the same worktree. These checkpoints survive app restarts on the same machine; older attempts without checkpoints cannot recover stages retroactively. New feedback invalidates the implementation checkpoint, and changed source or project commands invalidate verification.

If the worker checkout is missing, Bossbench recreates it from its retained commit or saved result when available. In a clean checkout at the saved revision, Bossbench clears a single unfinished cherry-pick when it can verify that the edit is already present. Dirty work can resume in its original checkout when the task inputs match. Previews use separate worktrees pinned to the selected result so later task edits cannot change an open result. Archive removes clean managed worktrees with `git worktree remove` after retaining their commits; dirty or busy worktrees are preserved. Existing clones from older versions remain untouched and are not reused for new runs.

Project settings → **How this project runs** controls setup. Automatic npm dependency setup is enabled by default, including for existing projects. Bossbench runs `npm ci --include=dev` when a lockfile exists, otherwise `npm install --include=dev --package-lock=false`, before task implementation and verification. It reuses a completed installation while package manifests, lockfiles, npm configuration, and the Node/npm toolchain match. Missing package directories trigger installation again. The runtime keeps a shared npm download cache while each worktree owns its own `node_modules`. Read-only planning and prerequisite assembly inspect source without setup. **Talk to Boss** reads an isolated source snapshot without installing dependencies or running **Prepare** commands, so discussion and adding backlog tasks remain available even when project setup is broken. Starting a task from chat still runs the normal task setup.

Use **Prepare** commands for custom setup or other package managers. An explicit package-manager install command takes precedence over automatic npm setup. Custom preparation runs for each attempt and again when its tracked source changes, including before combined-result checks, integration checks, and previews. Turn off automatic npm installation to manage dependencies entirely through those commands.

Project settings → **How this project runs** → **Command timeout (minutes)** sets the time allowed for each setup, verification, and evidence-capture command, including during integration. The default is 30 minutes; choose 1–120 minutes. Changes apply to newly started commands and replace task-specific timeout extensions; commands already running keep their original deadline. Timeout errors show the full command, its time limit, and the last captured output.

When project setup or verification fails, the worker receives the failure output and repairs the existing worktree. Setup failures and failed project checks have separate two-attempt budgets. Actionable independent-review findings are tracked separately. After two unsuccessful repairs to verification commands with code progress, Boss reassesses the saved plan, implementation, and failures read-only. A concrete revised approach permits up to two more attempts on those checks. Missing human input produces a specific question. Each execution or integration phase has one reassessment for failed verification commands. Budgets and the reassessment survive restarts; repeated failures without code changes stop early. An interrupted reassessment requires explicit recovery and is not automatically repeated. Setup repairs run before the task continues, retaining the saved plan and existing work. For an out-of-sync npm lockfile, the runtime refreshes it within the existing manifest constraints without running lifecycle scripts; the worker reviews and commits the changes, then normal installation must succeed. Setup repairs appear in the result you review. Required checks and independent review still gate the result. Timeouts trigger investigation without automatically raising the limit. Repair and reassessment progress remain visible and cancellable. Credentials, missing access, unavailable toolchains, provider failures, process ownership problems, and out-of-scope decisions still require recovery.

Repairs and unchanged retries keep the saved task worktree and its original base even when `main` advances. A reply to a recovery request is passed to the worker without discarding its plan or unfinished files. Unrelated edits in the primary checkout remain untouched. On **Complete**, the accepted result is reconciled with the latest primary revision in a separate integration worktree, then checked before publication. If unfinished Git work or changed prerequisites prevent safe reuse, choose **Continue in a new workspace** on the task. Bossbench uses a compatible saved result if available, otherwise it restarts from the task brief. Unfinished edits stay in the original checkout. Choose **Recheck original workspace** if you have restored it and want the worker to continue there.

Tasks waiting for your answer, permission, or recovery appear in **Needs attention**. A parent task also appears there when one of its delegated tickets needs input. Automatic repairs stay in **In progress** while they run. Boss-created tickets show **Ticket complete** and count toward progress once their current results pass verification; they need no individual approval. Dependent tickets continue automatically, and Boss prepares the combined result for **Ready for review**. Review, request changes, or complete the parent task; completing it accepts and applies the included ticket revisions together. Ticket evidence remains available to inspect.

Failed reviews explicitly distinguish agent-fixable defects from missing human input. The first reviewer checks the full result and groups related defects. Each follow-up receives the prior findings and an inline repair diff when it fits. Exact Git ranges identify changes to the application and review snapshots, including larger patches. It checks the repair, its regressions, and affected behavior. The task card shows the issue and repair number. Each blocking finding has a stable ID, a reference to the acceptance criterion, and a concrete failing example. Follow-ups must close or update every open ID. New material regressions get separate IDs. Two consecutive partial reviews of the same criterion trigger a read-only Boss reassessment before another worker starts. Boss must supply a revised approach and a concrete completion test to continue. Two further consecutive partial reviews of that criterion pause automatic repair. The checkpoint and its decision survive a restart. An unchanged result, a recurring defect, or a reviewer reporting stalled progress pauses the repair. A genuine human blocker shows **What is blocking this?** and **What I need from you**; exhausted or stalled agent work shows **How to continue**. Technical failure details remain available below. Classification uses the existing reviewer call. Follow-up reviews use the existing independent reviewer call. Saved reviews without the new fields remain readable. Questions and replies survive restarts and are passed to the repair agent.

**Continue with agent** sends your reply to the worker using the existing plan and files, then runs fresh verification. **Allow more time** increases that task's command budget (up to two hours) and resumes the saved check. You can also edit project settings or correct the issue yourself, then choose **Recheck after my fix**. A fresh actionable review finding can continue after a user-requested repair. Repairs never bypass required checks or grant permissions; if an integration repair changes an accepted result, it requires fresh review and acceptance before publication.

Your explicit recovery guidance reaches the worker and reviewer, survives restart, and accompanies combined results and integration. For example, “I will check browser behavior manually in review; do not run that browser smoke” revises the agent-generated verification plan. The result can proceed to review with that verification honestly marked pending. It does not claim the test passed or accept the result for you. Commands explicitly configured under **Verify** and **Browser checks** still run; change those in project settings when needed.

### Browser checks

Agent shell commands can encounter macOS sandbox restrictions before Chrome opens a page (for example, Crashpad `bootstrap_check_in` permission errors). Giving a browser a writable profile alone does not remove those restrictions. Configure **Browser checks** and a **Web preview** in **How this project runs** to run browser verification through Bossbench's local command runner. As with setup and Verify commands, these are trusted project commands running on the host; the agent's sandbox permissions stay unchanged. No commands are inferred from task text or permission requests.

Bossbench starts the configured preview in the prepared worktree, verifies its owned loopback listener, passes `BOSSBENCH_PREVIEW_URL` to browser checks, records their output before independent review, and stops the preview afterward, including on failure or cancellation. Browser checks use the same timeout, repair, restart, and integration verification rules as other configured checks. Failed ordinary checks prevent browser checks from starting. The browser executable must already be installed.

For a Vite client, configure this preview command (each argument is a separate entry in the editor):

```json
{"command":"npm","args":["--prefix","client","run","preview","--","--host","127.0.0.1","--port","{port}","--strictPort"]}
```

`{port}` is replaced with the allocated preview port without invoking a shell. Configure a browser check such as `node scripts/tests/browser-smoke.cjs`. The script should read `process.env.BOSSBENCH_PREVIEW_URL`, use a fresh profile under `process.env.BOSSBENCH_RUN_BROWSER_DIR`, close the browser in `finally`, and exit nonzero on failed assertions. Existing scripts with a different URL variable can map it to `BOSSBENCH_PREVIEW_URL` before starting. Use synthetic fixtures and retain any desired output via **Retained result files**. Capture commands still run after independent review; use Browser checks for evidence that the reviewer needs to see.

For an existing `ux-account-gallery-smoke.cjs` that reads `UX_PREVIEW_URL`, this browser-check command connects it to the allocated preview without changing the script:

```json
{"command":"node","args":["-e","process.env.UX_PREVIEW_URL=process.env.BOSSBENCH_PREVIEW_URL;require('./scripts/tests/ux-account-gallery-smoke.cjs')"]}
```

For an opt-in check of the browser execution path, `node --import tsx scripts/browser-runtime-smoke.ts` launches Playwright Chromium against a disposable local fixture, checks navigation and interaction, then verifies preview cleanup. Set `BOSSBENCH_SMOKE_BROWSER_EXECUTABLE` to an installed Chrome executable if Playwright's bundled browser is unavailable. This uses no model and does not operate on connected projects.

An optional `.worktreeinclude` file in your repository root uses Git ignore patterns to select ignored local setup files to copy into new worktrees. Only matching ignored files are copied; symlinks are skipped and existing files are never overwritten. For example:

```gitignore
.env.local
config/local.json
```

See [the worktree decision](adr/009-managed-worktrees.md). `node --import tsx scripts/worktree-sandbox-smoke.ts` checks the installed Codex OS sandbox against disposable worktrees without model inference.

## Current boundaries

Provider availability depends on the installed agent's authentication, supported version, and selected model entitlement. Bossbench does not store credentials or rewrite global provider preferences. Permission requests requiring expanded authority are declined and reported. Claude and Codex have distinct supported tool boundaries; consult the provider compatibility notes before promising an authentication mode or capability.

Integrations run one at a time per repository. When primary advances, an accepted patch may still integrate if three-way application preserves the accepted change, configured checks pass, and a fresh independent review passes. Workers can prepare a reconciled revision or ask a product question; changed results require fresh acceptance. An ambiguous candidate never silently publishes. A dirty primary checkout is never stashed, reset, or committed by Bossbench.

Boss may split an outcome into small tickets. Internal dependencies can use reviewed prerequisite results in isolated workspaces before acceptance; external dependencies require verified application. Human inspection is optional, while checks and stable results remain required. Network services and arbitrary application scripts are not isolated merely by assigning a worker resource key. This build is intended for local use and development; cross-platform support, remote execution, and public distribution are outside this release scope.

Only the runtime writes task metadata. Use Export project to save a `.bossbench.bundle` outside the checkout, then Import project into an empty destination on another installation. Bundles retain committed code, state history, archived results and artifacts; uncommitted working files and credentials are excluded. Reconnecting a repository rebuilds local indexes from its state branch. An interrupted publication lock is reported for recovery rather than automatically deleted.

Artifacts are limited to 10 MiB per file and 50 MiB of distinct content per task across revisions. Oversized evidence produces an actionable failure; existing evidence is retained. Archive removes active records through a Git commit while keeping recoverable history. See [the storage decision](adr/007-portable-evidence-and-archives.md).

## Source layout

- `apps/desktop`: Electron shell, preload bridge, isolated previews, utility-process host.
- `packages/contracts` and `packages/domain`: shared types, schema validation, state invariants.
- `packages/runtime`: durable workflow orchestration, local registry, checks, previews, recovery.
- `packages/git` and `packages/records`: Git worktrees, guarded publication, repository records.
- `packages/providers`: installed Codex and Claude adapters, deterministic sample provider, and protocol fixtures.
- `packages/processes`: writable resource leases, owned subprocesses, preview ports and recovery manifests.
- `packages/ui`: reusable web interface.
- `tests/scenarios`: workflow and failure-recovery tests using real Git repositories.

See the [milestone notes](MILESTONES_3_TO_6.md) for acceptance evidence and the [architecture decisions](adr) for implementation details.
