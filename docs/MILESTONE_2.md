# Parallel workflow verification

M2 implements explicit dependencies between the current one-ticket tasks, fair bounded scheduling, isolated runtime resources, and serialized completion. The desktop exposes dependency selection, shared-resource names, waiting reasons, and project/global/provider concurrency settings.

Final verification: TypeScript and the production build passed; all **75 tests across 11 files** passed in 364 seconds. The full test report is `.bossbench-local/m2-tests.json`.

The deterministic three-ticket demonstration passed on macOS on 13 November 2026. Alpha and beta provider workers overlapped in separate source clones and writable data directories. Their previews used distinct healthy loopback ports. Combined had no runs while either prerequisite was awaiting acceptance or integration. Approval alone did not release it.

Completing both prerequisites together admitted one integration worker at a time. The second clean patch retained its original acceptance after exact-delta verification, project checks, and a fresh independent review on the advanced primary branch. Combined then started automatically with both applied commits in its base ancestry, concatenated the input files, and completed. Restart restored all three Complete receipts and the dependency graph. The sample's primary branch contained the initial commit plus exactly three worker-created integration commits.

The six cross-package M2 scenarios also passed: overlapping execution and resource isolation, shared-resource exclusion without starving unrelated work, cycle/missing/self-dependency rejection, global/provider limits across projects with cancellation, a blocked integration releasing the repository queue, and interrupted execution with dependency recovery after restart. Separate scheduler, Git, process, provider, IPC, and UI tests cover their module boundaries.

The Electron desktop smoke passed the same journey through the actual controls: save concurrency settings, create backlog tasks, select dependencies by title, edit shared resources, start work, observe two worker runs and a waiting dependent, complete all three results, and restart. It verified distinct ready previews and restored dependencies, concurrency limits, and applied commits. Each smoke uses a separate Electron profile and temporary runtime directory.

The real Codex smoke also passed. Its first two worker sessions overlapped for 17.235 seconds, using the provider-discovered `gpt-6.1-sol` model. Alpha, beta, and combined reached verified Complete and survived restart. The final sample primary commit was `54e82630b4c5cfb8b2d935aa12e08e16e0a3ca0b`; beta's integration onto the advanced primary also passed the fresh integrated-result review. Exact combined file contents and the four-commit primary history were asserted by the script.

Four additional regression scenarios passed for a dependency rewritten between admission and base capture, cancellation during preview startup, retaining applied-commit provenance after a receipt failure, and keeping capacity reserved when process shutdown cannot be confirmed. Process tests also prove that a dead launcher with surviving group children remains an unknown owner after restart and is never signalled by a new runtime.

## Reproduction

```sh
npm run typecheck
npm test
npm run build
npm run demo:m2
npm run smoke:m2-ui
npm run smoke:m2-real
```

The real smoke uses the installed authenticated Codex connection and consumes account usage. The other commands use local fixtures without inference. Runtime tests require permission to spawn local child processes, bind loopback preview ports, and inspect owned listeners with macOS `lsof`/`ps`. The desktop smoke needs a graphical macOS session.

Runtime reports are `.bossbench-local/m2-fake-workflow.json` and `.bossbench-local/m2-codex-workflow.json`. Desktop verification writes its report and screenshots to the temporary directory printed by the smoke script; this verification's report and key screenshots are also copied to `.bossbench-local/m2-ui/`. These local evidence files and disposable repositories are excluded from source control.

## Scope

Dependencies are explicit task IDs; Boss does not yet decompose one task into multiple tickets. Configured shared-resource names exclude concurrent execution/integration jobs inside this runtime. Preview recipes must use their own assigned data/database/browser directories; a fixed external mutable preview service is outside that guarantee. Resource directories are retained locally for diagnosis, while live leases are revoked after owned processes stop.

Conflicting patches, changed behavior, dirty primary checkouts, and unknown previous process ownership remain visible recovery conditions. No semantic conflict resolution or implicit reacceptance is claimed. Combined multi-ticket evidence, Claude execution, archive/export, and release packaging remain later milestones. See ADR 004 and ADR 005 for scheduling and process ownership details.
