# First workflow implementation boundaries

The clone-based workspace details below describe the original implementation. [ADR 009](009-managed-worktrees.md) supersedes them with native Git worktrees and runtime-owned setup.

The first milestone uses one ticket per task and a provider-independent runtime. Each role is a distinct run: Boss planning, implementation worker, reviewer, and integration worker. Questions are durable structured planning results; answering one starts a new planning run from saved context.

The desktop hosts the runtime in Electron utilityProcess and uses a narrow IPC bridge. SQLite records machine-specific project locations; the state branch records task intent, answers, results, configuration, and completion operations. Ordinary application components have no direct provider or Git access.

Workers receive private clones. Codex is configured with writable roots limited to the assigned clone and its Git directory; Boss and reviewers are read-only. Native escalation requests are denied. The real provider probe demonstrated a commit without expanding those permissions. Process/runtime access outside the clone is not represented as a worktree security property.

The initial publication gate deliberately requires the primary base to match the result base. It checks exact candidate/accepted tree equality, required checks, clean candidate state, and guarded primary publication. This establishes a small verifiable workflow before implementing semantic conflict reconciliation. Request changes prepares a new result on current primary when the base has advanced.

Integration candidates are pinned by operation and attempt epoch. They are persisted before publication. Recovery checks whether the candidate already appears in primary history and restores the receipt rather than rerunning integration. Failed checks never become Complete through a card action.

Implementation agents worked in the same checkout with disjoint owned directories and shared contracts; the lead integrated and reviewed their changes. This development arrangement avoids parallel edits to shared files during bootstrap. The product's worker execution uses separate clones.

The first workflow retains written evidence in Git. Binary evidence retention, archive, dependency scheduling, Claude parity, broader permission interactions, and a complete allowance view remain later milestones. Generic projects without discovered preview commands still receive a readable result.
