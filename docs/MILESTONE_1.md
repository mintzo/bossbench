# First complete workflow verification

Verified on macOS on 13 November 2026.

The real Codex run created a task in the Fieldnotes sample, asked which accent color to use, recovered that question after a runtime restart, and accepted a blue accent answer. Distinct Boss, worker, reviewer, and integrator runs then produced and applied the result. Complete was requested without opening the evidence.

The integration worker created commit `eff539d9927523f00b5c9e7b17828eb836ae096e` on the sample's primary branch. A subsequent runtime and desktop restart restored the Complete state and the same applied commit. Required project checks and independent review passed.

Desktop verification opened the actual generated result after completion. Empty and malformed email addresses were rejected. Submitting `sample@example.com` displayed “Thanks for trying the newsletter signup! No email was sent.” without navigation or a network request. The preview exposed neither `window.bossbench` nor Node's `require`/`process` globals.

The deterministic acceptance suite additionally exercises backlog without dispatch, replayed answers without duplicate workers, primary unchanged before acceptance, dirty index and untracked-file preservation, retry of the same completion operation, written-only completion without a code commit, cancellation, and recovery when a commit is applied before its receipt is recorded.

Reproduce with `npm run demo`, `npm run smoke:real`, and the desktop smoke scripts listed in the README. Real smoke consumes provider account usage; ordinary tests do not. Local reports and screenshots are in `.bossbench-local/` and are intentionally excluded from source control.

This evidence establishes the first workflow. It does not establish Claude parity, automatic conflict resolution, dependency scheduling, archive/export, binary retention, or signed distribution.
