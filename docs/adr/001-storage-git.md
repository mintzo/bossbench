# ADR 001: durable records and guarded Git publication

The clone-based workspace details below describe the original implementation. [ADR 009](009-managed-worktrees.md) supersedes them with native Git worktrees and runtime-owned setup.

Status: accepted for the first local milestone.

The source repository stores structured project/task records and readable brief, plan, and result documents on an ordinary `bossbench/state` branch. A single RecordsStore serializes saves; commits use an isolated index and compare-and-swap of that branch. It never stages the user's checkout. Record revisions must increase on changed saves. Failed commits do not acknowledge durable milestones. A fresh RecordsStore reconstructs state directly from Git, without its disposable local indexes.

Workers execute in independent full clones outside the source checkout. Clone uses no hardlinks or alternate object store, fetches an exact base commit, and removes its source remote. Source access must separately be denied by the provider sandbox: a clone alone is not confinement. The harness imports immutable source/candidate references under `refs/bossbench/`. Workers, not harness code, create application commits.

Publication accepts exactly one verified candidate commit based directly on the recorded primary head. If already applied, retry returns the existing candidate without another commit. Otherwise an exclusive publication lock, branch/base checks, and Git's normal protections guard the update. A clean checked-out primary uses fast-forward-only merge with autostash and ignored-file overwrite disabled. Dirty checkout or an active Git operation blocks. An unchecked-out primary uses expected-old-value update-ref. No reset, stash, force update, or unrelated staging occurs. Main is never knowingly updated behind a checkout.

External editors do not honor the Bossbench lock. Preflight/recheck and ordinary Git protections are conservative safeguards, not an OS transaction. If the target changes, verification must be repeated on a newly prepared candidate. A leftover publication lock after process death is a visible recovery blocker; the service does not guess ownership or delete another process's lock. Already-applied candidates can still be reconciled without acquiring the lock.

The runtime owns acceptance, current worker epoch, check receipts, and integration operation persistence. It must persist and pin the candidate before publish, validate the live epoch before calling publish, then reconcile the actual branch and record the receipt. RepositoryService alone cannot establish product acceptance or semantic equivalence.

Record storage intentionally supports only retained written results for this milestone. Binary artifact persistence/export and archive are later explicit operations; generic save refuses task deletion. Credentials and machine locations are not inserted by the storage layer. Structured artifact paths must be relative; the runtime must redact sensitive free-text provider output before saving.

Implementation collaboration exception: the first milestone is authored in one shared checkout with disjoint package ownership and a single lead controlling root configuration and Git commits. Product worker runs use isolated clones as described above.
