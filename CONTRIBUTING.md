# Contributing to Bossbench

Bossbench is developed locally on macOS. Push source branches explicitly. The local `bossbench/state` branch holds project conversations and task records and should stay on your machine.

Use a supported Node LTS release (22.13+, 24, or 26), npm 10+, and Git. Run `npm ci`, then `npm run dev`. The project registry setting is local to this repository. Installed Codex and Claude connections manage their own authentication; do not copy credentials into the application, fixtures, commits, or reports.

Run `npm run typecheck`, `npm test`, and `npm run build` for a change that crosses package boundaries. Tests create disposable repositories and subprocesses without inference. Process and preview tests need permission to bind loopback ports and inspect owned listeners. Desktop smoke scripts need a graphical macOS session. Real-provider smoke commands consume the selected account's usage and must be intentional.

Use `npm run test:quick` for type checking and unit tests, or `npm run test:watch` for continuous unit-test feedback. Use `npm run test:changed` for tests affected by uncommitted changes, or `npm test -- path/to/file.test.ts` for a focused run. `npm run test:integration` covers the remaining tests, and `npm test` always runs both groups. New tests default to the integration group unless their path matches a unit pattern in `vitest.config.ts`. Run the full suite before merging: Git fixtures and subprocess scripts are not always visible to affected-test selection. Keep the two-worker default unless benchmarking shows that higher concurrency is stable; the Git/process fixtures can hit their timeouts under contention.

Keep application commits separate from repository-owned metadata. Workers create source and integration commits; the runtime validates publication. Do not weaken the primary-base guard, include unaccepted dependencies, infer acceptance from inspection, or replace an immutable result in place. A new result must require a new user decision when its outcome changes.

Shared contracts are in `packages/contracts`; domain validation and scheduling stay independent of Electron. Provider adapters own native protocol differences, permission boundaries, configuration resolution, and measurement normalization. UI components consume the application API. Native dialogs, privileged IPC, preview isolation, and managed shutdown belong to the desktop shell.

For parallel work, agree on shared types first and assign nonoverlapping paths. Test the assembled workflow after merging lanes. Use real Git/process fixtures for races and recovery; reserve provider inference for compatibility and acceptance checks. Add regressions for observable failures, not tests that only repeat implementation details.

Local `.bossbench-local/` reports and screenshots are intentionally excluded from Git. Preserve user edits and the current checkout when testing failures. Never use a real project as a destructive fixture.
