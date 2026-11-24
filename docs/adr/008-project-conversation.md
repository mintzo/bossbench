# ADR 008: Project conversation and deliberate task creation

Date: 14 November 2026. Status: implemented.

Talk to Boss is a persistent conversation owned by the project. The earlier interface reused Add task and immediately turned every submitted message into a task. General discussion, questions, and status requests now create conversation messages and Boss runs without a task, ticket, or worker.

Each submitted message starts a bounded, read-only Boss turn with recent conversation, project context, and existing task summaries. The provider returns a validated reply and zero or more structured task actions. Codex and Claude share the same contract. The model proposes actions and the runtime validates them against current project state before committing the records. Result acceptance, publication, and settings changes remain explicit app operations.

An explicit request to fix, investigate, or implement work can create a task and enter normal planning and execution. An explicit backlog/later request creates an idle backlog task. Exploration, explanations, hypothetical changes, greetings, and status questions do not create work. When intent or scope is unclear, Boss asks in the conversation. A follow-up can authorize a previously discussed action. The runtime does not use a keyword classifier for real providers; the deterministic sample adapter has separate fixture behavior.

An explicit request about an existing task can start backlog work, move eligible work back to backlog, rename a task, edit an unstarted brief, or archive settled work. Existing tasks are identified by project task ID and linked in the reply. Archived tasks retain a restore point and their conversation links.

User messages, turns, and run records are separate from tasks under the optional version-2 `conversation` project field. Existing projects require no destructive migration. A readable transcript is retained at `.boss/conversations/boss.md`; canonical JSON, usage, and task links are carried in the state branch and exported bundles. Saved messages and their links are append-only. Archiving a linked task preserves the conversation and its link to retained history. Full native tool/provider transcripts remain outside repository records.

Conversation turns share scheduler capacity with task runs and serialize within a project. They use isolated workspaces and owned process leases. Requested and actual run configurations remain distinct; chat usage contributes to project totals without inventing tasks. Retry and interruption preserve earlier attempts. The assistant reply, task records, and completed turn are saved together before a started task is dispatched, preventing a replay from creating duplicate work.

The interface stays open after sending, shows queued/thinking/interrupted states, supports stopping or retrying a reply, and links affected tasks. Add task retains its explicit form. General chat is not an approval dialog or a required step before direct task creation.

Verification on 14 November 2026 covered the native Electron interface with its own temporary application profile, including discussion with zero tasks, restart and context recall, a linked idle backlog task, the separate Add task form, and project usage. The real Codex workflow additionally carried an explicitly requested written report through Boss planning, a worker, and independent review to Results. Native Claude verified discussion and contextual backlog creation. Both real-provider probes preserved the primary branch and retained conversation and tasks after restart. Reports are under `.bossbench-local/boss-chat-ui-final/report.json`, `.bossbench-local/boss-chat-real-workflow.json`, and `.bossbench-local/boss-chat-claude-workflow.json`.

Runtime regression coverage includes shared capacity and ordered conversation context, initial-save rollback, commit acknowledgement loss without duplicate tasks, interruption and retry with retained configuration and partial usage, cancellation and shutdown recovery, and rejection of writes to the read-only chat workspace. Record tests cover transcript export/import and retained links through task archive and restore.

The final regression run passed all 168 tests across 27 files (`npm test -- --maxWorkers=4`), including the existing milestone workflows. TypeScript checking and the production build also passed. The machine-readable test report is `.bossbench-local/boss-chat-tests.json`.
