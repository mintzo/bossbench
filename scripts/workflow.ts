import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { BossbenchRuntime } from '../packages/runtime/src/index.js';
import { FakeAdapter, CodexAdapter } from '../packages/providers/src/index.js';
import type { AppCommand, ProviderId, Task } from '../packages/contracts/src/index.js';

export async function demonstrate(provider: Extract<ProviderId, 'fake' | 'codex'>): Promise<void> {
  const dataDirectory = await mkdtemp(join(tmpdir(), `bossbench-${provider}-workflow-`));
  let runtime = new BossbenchRuntime({ dataDirectory, adapters: [provider === 'fake' ? new FakeAdapter() : new CodexAdapter()] });
  let last = '';
  const log = () => runtime.subscribe(snapshot => {
    const task = snapshot.projects[0]?.tasks[0];
    if (!task) return;
    const message = `${task.stage}/${task.execution}: ${task.history.at(-1)?.message ?? ''}`;
    if (message !== last) { console.log(message); last = message; }
  });
  log();
  try {
    await runtime.initialize();
    const initial = await runtime.snapshot();
    if (!initial.providers.find(item => item.id === provider)?.ready) throw new Error(initial.providers[0]?.message ?? 'Provider unavailable.');
    const send = async (command: Omit<AppCommand, 'commandId'> | Record<string, unknown>) => runtime.command({ ...command, commandId: randomUUID() } as AppCommand);
    let snapshot = await send({ type: 'createSample', provider });
    const projectId = snapshot.projects[0]!.id;
    console.log(`Sample repository: ${snapshot.projects[0]!.repositoryPath}`);
    snapshot = await send({ type: 'createTask', projectId, start: true, description: 'Add a newsletter signup form to this sample landing page. It should validate an email address and show a local success message, without a backend or sending email. Ask me which accent color to use before implementing.', configuration: { provider, ...(provider === 'codex' ? { effort: 'low' } : {}) } });
    const taskId = snapshot.projects[0]!.tasks[0]!.id;
    await runtime.waitForIdle();
    let task = (await runtime.snapshot()).projects[0]!.tasks[0]!;
    if (task.intervention?.kind !== 'question') throw new Error(`Expected the required accent question: ${task.intervention?.prompt ?? task.stage}`);
    // Prove the unanswered question is repository-owned and survives runtime replacement.
    await runtime.shutdown();
    runtime = new BossbenchRuntime({ dataDirectory, adapters: [provider === 'fake' ? new FakeAdapter() : new CodexAdapter()] }); log(); await runtime.initialize();
    task = (await runtime.snapshot()).projects[0]!.tasks[0]!;
    await send({ type: 'answer', projectId, taskId, interventionId: task.intervention!.id, answer: 'Use a calm blue accent.' });
    await runtime.waitForIdle(); task = (await runtime.snapshot()).projects[0]!.tasks[0]!;
    assertReady(task);
    const resultId = task.result!.id;
    await send({ type: 'complete', projectId, taskId, resultId });
    await runtime.waitForIdle(); task = (await runtime.snapshot()).projects[0]!.tasks[0]!;
    if (task.stage !== 'complete' || !task.operation?.appliedCommit) throw new Error(task.intervention?.prompt ?? `Unexpected ${task.stage}`);
    const appliedCommit = task.operation.appliedCommit;
    await runtime.shutdown();
    runtime = new BossbenchRuntime({ dataDirectory, adapters: [provider === 'fake' ? new FakeAdapter() : new CodexAdapter()] }); await runtime.initialize();
    task = (await runtime.snapshot()).projects[0]!.tasks[0]!;
    if (task.stage !== 'complete' || task.operation?.appliedCommit !== appliedCommit) throw new Error('Restart did not preserve completion.');
    const report = { provider, dataDirectory, repository: (await runtime.snapshot()).projects[0]!.repositoryPath, taskId, resultId, appliedCommit, stages: ['question', 'restart', 'answer', 'worker', 'reviewer', 'result', 'direct-complete', 'integrator', 'verified-commit', 'restart-complete'], runs: task.runs, checks: task.result!.checks, finishedAt: new Date().toISOString() };
    const reportPath = resolve(`.bossbench-local/${provider}-workflow.json`);
    await mkdir(resolve('.bossbench-local'), { recursive: true }); await writeFile(reportPath, JSON.stringify(report, null, 2));
    console.log(`PASS: full ${provider} workflow; primary commit ${appliedCommit}\nEvidence: ${reportPath}\nRuntime data: ${dataDirectory}`);
  } finally { await runtime.shutdown(); }
}
function assertReady(task: Task): void { if (task.stage !== 'results' || task.evidence !== 'ready' || !task.result) throw new Error(task.intervention?.prompt ?? `Result not ready: ${task.stage}`); }
