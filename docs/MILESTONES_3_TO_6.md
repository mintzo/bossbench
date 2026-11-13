# Milestones 3–6: implementation and local verification

Updated 14 November 2026. Packaging, installers, signing, notarization, and public distribution are excluded at the owner's request. This record distinguishes executed automation from human usability and release checks.

## Implemented outcomes

| Milestone | Result |
| --- | --- |
| M3: product review | Boss creates actual ticket graphs; reviewed prerequisites are assembled privately; a parent exposes combined evidence and accepts exact child revisions. Feedback retains old results, invalidates dependent evidence, and prepares a new revision. Integration preserves acceptance only when the accepted change is independently verified; changed outcomes require a new decision. |
| M4: provider portability | Installed Codex and Claude adapters share runtime semantics. Provider/model/effort controls validate supported selections; active runs retain their actual settings. Usage observations replace cumulative totals without double counting; account allowances retain scope and freshness separately. |
| M5: durability | Version 2 records migrate version 1 settings, retain immutable results and binary artifacts, archive and restore whole outcome families, and transfer code/state/evidence in self-contained Git bundles. No local cache is required for reconstruction. |
| M6: local readiness | Readiness/error states, settings, project recipes, contributor setup, compatibility notes, isolated previews/artifacts, and desktop owner journeys are implemented. Packaging and public release remain deferred. |

## Reproducible checks

Final verification on 14 November 2026 passed: **125 tests across 22 files** with four independent test workers, TypeScript checking, and the development build. Deterministic milestone, real Codex, real Claude, native permission, and M2/M3/M5 desktop workflows also passed. The final suite ran after implementation was frozen; its JSON receipt is `.bossbench-local/final-tests.json`.

Run `npm run typecheck`, `npm test`, and `npm run build` from the repository. The deterministic suite performs real Git and subprocess operations without model inference. Process tests need loopback binding and owned-process inspection. Run native desktop journeys sequentially in a graphical macOS session.

| Command | Observable verification |
| --- | --- |
| `npm run demo:milestones` | Three actual delegated children, combined evidence, prerequisite feedback and downstream regeneration, one final feature commit, written-result feedback, whole-family archive, export, deletion of original data, import/restore, exact artifact bytes, reopened preview, and restart. |
| `npm run smoke:feature-real` | Real Codex planning/delegation, prerequisite assembly, independent reviews, combined result, parent acceptance, exact output files, one final integration commit, and complete child receipts after restart. Consumes account usage. |
| `npm run smoke:claude-real` | Real Claude planning, worker commit, independent review, direct Complete, integration, checks, retained artifact, measured usage, and restart. Consumes account usage. |
| `npm run smoke:claude-permissions` | Real native CLI permission callback overrides broad allow rules, blocks an outside write, permits an assigned-workspace write, and suppresses a supplied startup hook. Consumes account usage. |
| `npm run smoke:m2-ui` | Concurrent workers, separate previews, dependency scheduling, completion, and restarted board in the actual Electron app. |
| `npm run smoke:m3-ui` | Interact with a result preview, request changes, inspect an old revision with acceptance disabled, approve/complete a new revision, directly drag written work to Complete, reset a task override, and complete a combined feature. |
| `npm run smoke:m5-ui` | View and save exact retained bytes, archive/export, remove the original sample, import/restore through native dialogs, recover completed/cancelled tasks, and restart. HTML evidence is escaped and has no application bridge or Node globals. |

Generated local evidence is ignored by Git under `.bossbench-local/`: `final-tests.json`, `milestones-workflow.json`, `real-feature-workflow.json`, `claude-runtime-workflow.json`, and the `m2-ui-final`, `m3-ui-final`, `m5-ui-final` directories. Real run failures remain visible in durable task/run history; retrying does not delete their usage or reviews.

The real Codex delegated feature passed with all four completion receipts pointing to `c7fff7a1fa4da1cc3d410936ed4e0518a0320864`. The fixture retained the rejected reviewer/assembly attempts, then retried only affected tickets after their briefs were corrected. Exact Git verification was preserved throughout.

A separate native historical-preview check passed after the UI navigation fix: the selected old result ID reached the runtime, the preview workspace HEAD matched its retained source and differed from the current revision, served bytes matched that old Git blob, and no new agent run started. See `m3-ui-final/historical-preview-check.json` and its screenshots.

## Acceptance coverage

| Specification scenarios | Executed coverage |
| --- | --- |
| A01–A04, A34 | M1 runtime and native UI journeys: Boss/Add task, backlog without dispatch, durable questions and replay-safe answers, separate delegated workers. M3 adds actual child ticket records and validated dependency graphs. |
| A05–A06 | Parallel scheduling scenarios, scheduler unit tests, and M2 native/real-provider journeys: concurrent independent work, shared-resource serialization, capacity limits, dependency waits, separate files/ports/data. |
| A07–A11, A19–A22 | Runtime result validation, M3 result scenarios, and native M3 journey: independent review, written proof, immutable revisions, feedback, combined evidence, approval-only and direct completion without inspection. |
| A12–A15, A17, A23–A24, A33 | Runtime/recovery and M5 scenarios, records portability tests, and M5 native journey: interrupted operations, retained configuration/usage, dirty checkout preservation, archived history, reconstruction and exact evidence after source/cache deletion. |
| A16, A25–A29 | Both provider transports and opt-in real workflows; configuration tests exercise inherited defaults, overrides, active-run immutability, incompatible settings, and provider capacity during a switch. Native controls show discovered supported choices. |
| A30–A32 | Provider usage/quota fixtures and UI aggregation tests: replay/cumulative deduplication, model attribution, partial/error usage, unavailable cost, stale refresh, separately scoped account windows. |
| A35–A42 | Real Git and runtime integration matrix: worker-owned commits, serialized application, accepted dependency filtering, product questions/revised results, lease release, primary advancement, dirty checkout blockers, crash after publication, cancellation and stale callbacks. |
| A18 | Both UI journeys are automated without requiring diffs or implementation details. Representative non-programmer usability sessions remain a human release check. |
| A43 | Development Electron app launches installed agents/previews and preserves state; native journeys check isolation. Packaged launch is deferred with packaging. |

The exact live provider/authentication matrix and tool restrictions are in [ADR 006](adr/006-provider-portability.md). Retention limits, schema migration, bundle format, and archive recovery are in [ADR 007](adr/007-portable-evidence-and-archives.md). Local environment and future-platform checks are in [LOCAL_RELEASE.md](LOCAL_RELEASE.md).

## Release checks still outside this implementation

Automated journeys do not establish non-programmer usability, signing identity, clean-machine compatibility, or provider authentication modes that were not exercised. Before a release, conduct the owner walkthroughs and validate the advertised environments and authentication modes. No Windows or Linux support is claimed.
