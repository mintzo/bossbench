import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AgentAdapter, AgentRunRequest, AppCommand, ProviderId, Task } from '../packages/contracts/src/index.js';
import { BossbenchRuntime } from '../packages/runtime/src/index.js';
import { CodexAdapter, FakeAdapter } from '../packages/providers/src/index.js';
import { git } from '../packages/git/src/index.js';

export async function demonstrateParallel(provider: Extract<ProviderId, 'fake' | 'codex'>): Promise<void> {
  const dataDirectory = await mkdtemp(path.join(tmpdir(), `bossbench-m2-${provider}-`));
  const delegate = provider === 'fake' ? new FakeAdapter() : new CodexAdapter();
  const intervals: { role: string; description: string; cwd: string; start: number; end?: number; dataDirectory?: string; providerStarted?: number }[] = [];
  let waitingWorkers = 0, openWorkers!: () => void;
  const workerBarrier = new Promise<void>(resolve => { openWorkers = resolve; });
  const adapter: AgentAdapter = {
    id: provider, detect: () => delegate.detect(),
    async run(request: AgentRunRequest) {
      if (request.role === 'worker' && waitingWorkers < 2) {
        waitingWorkers++; if (waitingWorkers === 2) openWorkers();
        // Start the two provider sessions together after the scheduler has independently admitted both.
        let timer: ReturnType<typeof setTimeout> | undefined;
        try { await Promise.race([workerBarrier, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('The scheduler did not admit two independent workers.')), 90000); })]); }
        finally { if (timer) clearTimeout(timer); }
      }
      const interval: typeof intervals[number] = { role: request.role, description: String(request.context?.description ?? ''), cwd: request.cwd, start: Date.now(), dataDirectory: request.env?.BOSSBENCH_RUN_DATA_DIR };
      intervals.push(interval);
      try { return await delegate.run({ ...request, onEvent: event => { if (event.type === 'progress' && event.text?.startsWith('Running worker with')) interval.providerStarted = Date.now(); request.onEvent?.(event); } }); }
      finally { interval.end = Date.now(); }
    },
  };
  let runtime = new BossbenchRuntime({ dataDirectory, adapters: [adapter] });
  let previous = '';
  const subscribe = () => runtime.subscribe(snapshot => {
    const state = snapshot.projects[0]?.tasks.map(task => `${task.title}: ${task.stage}/${task.execution}${task.waitingReason ? ` (${task.waitingReason})` : ''}`).join('\n') ?? '';
    if (state && state !== previous) { console.log(state); previous = state; }
  });
  subscribe();
  try {
    await runtime.initialize();
    assert.equal((await runtime.snapshot()).providers[0]?.ready, true, (await runtime.snapshot()).providers[0]?.message ?? 'Provider is unavailable.');
    const send = (command: Record<string, unknown>) => runtime.command({ ...command, commandId: randomUUID() } as AppCommand);
    const project = (await send({ type: 'createSample', provider })).projects[0]!;
    await send({ type: 'updateScheduling', projectId: project.id, projectLimit: 2, globalLimit: 4, providerLimits: { [provider]: 2 } });
    const descriptions = provider === 'fake' ? ['Parallel demo: alpha', 'Parallel demo: beta', 'Parallel demo: combined'] : [
      'Create alpha.txt containing exactly the line "alpha ready" followed by a newline. Change no other project files. This is an independent ticket; there is no missing product decision.',
      'Create beta.txt containing exactly the line "beta ready" followed by a newline. Change no other project files. This is an independent ticket; there is no missing product decision.',
      'Read the completed alpha.txt and beta.txt files and create combined.txt containing their exact contents concatenated in that order. Preserve both inputs and change no other project files.',
    ];
    const create = async (description: string, dependsOn: string[] = []) => {
      const snapshot = await send({ type: 'createTask', projectId: project.id, description, start: false, dependsOn, configuration: { provider, ...(provider === 'codex' ? { effort: 'low' } : {}) } });
      return snapshot.projects[0]!.tasks.at(-1)!;
    };
    const alpha = await create(descriptions[0]!), beta = await create(descriptions[1]!), combined = await create(descriptions[2]!, [alpha.id, beta.id]);
    await Promise.all([alpha, beta, combined].map(task => send({ type: 'startTask', projectId: project.id, taskId: task.id })));
    await runtime.waitForIdle();
    const get = async (task: Task) => (await runtime.snapshot()).projects[0]!.tasks.find(item => item.id === task.id)!;
    const readyA = await get(alpha), readyB = await get(beta);
    for (const task of [readyA, readyB]) assert.equal(task.stage, 'results', task.intervention?.prompt ?? 'A prerequisite result was not prepared.');
    assert.equal((await get(combined)).runs.length, 0, 'Dependent ran before its prerequisites were integrated.');
    const workers = intervals.filter(run => run.role === 'worker'); assert.equal(workers.length, 2);
    assert(workers[0]!.start < workers[1]!.end! && workers[1]!.start < workers[0]!.end!, 'Worker provider calls did not overlap.');
    if (provider === 'codex') {
      assert(workers.every(run => run.providerStarted), 'Both real worker sessions must acknowledge starting.');
      assert(workers[0]!.providerStarted! < workers[1]!.end! && workers[1]!.providerStarted! < workers[0]!.end!, 'Real worker execution did not overlap.');
    }
    assert.notEqual(workers[0]!.cwd, workers[1]!.cwd); assert(workers.every(run => run.dataDirectory)); assert.notEqual(workers[0]!.dataDirectory, workers[1]!.dataDirectory);
    assert.equal(readyA.result?.preview?.status, 'ready'); assert.equal(readyB.result?.preview?.status, 'ready'); assert.notEqual(readyA.result!.preview!.url, readyB.result!.preview!.url);
    assert((await fetch(readyA.result!.preview!.url!)).ok); assert((await fetch(readyB.result!.preview!.url!)).ok);
    // Acceptance alone cannot unlock the dependent: both changes must actually reach primary.
    await send({ type: 'approve', projectId: project.id, taskId: alpha.id, resultId: readyA.result!.id }); await runtime.waitForIdle();
    assert.equal((await get(combined)).runs.length, 0);
    await Promise.all([readyA, readyB].map(task => send({ type: 'complete', projectId: project.id, taskId: task.id, resultId: task.result!.id })));
    await runtime.waitForIdle();
    const doneA = await get(alpha), doneB = await get(beta), readyCombined = await get(combined);
    for (const task of [doneA, doneB]) assert.equal(task.stage, 'complete', task.intervention?.prompt ?? 'A prerequisite was not integrated.');
    assert.equal(readyCombined.stage, 'results', readyCombined.intervention?.prompt ?? 'The dependent result was not prepared.');
    const integrations = intervals.filter(run => run.role === 'integrator'); assert.equal(integrations.length, 2); assert(integrations[1]!.start >= integrations[0]!.end!, 'Integration workers overlapped.');
    for (const task of [doneA, doneB]) await git(project.repositoryPath, ['merge-base', '--is-ancestor', task.operation!.appliedCommit!, readyCombined.result!.baseCommit]);
    await send({ type: 'complete', projectId: project.id, taskId: combined.id, resultId: readyCombined.result!.id }); await runtime.waitForIdle();
    assert.equal((await get(combined)).stage, 'complete', (await get(combined)).intervention?.prompt ?? 'The dependent was not integrated.');
    const contents = await Promise.all(['alpha', 'beta', 'combined'].map(name => readFile(path.join(project.repositoryPath, `${name}.txt`), 'utf8')));
    assert.equal(contents[2], contents[0]! + contents[1]!);
    assert.equal(await git(project.repositoryPath, ['rev-list', '--count', 'main']), '4');
    await runtime.shutdown(); runtime = new BossbenchRuntime({ dataDirectory, adapters: [delegate] }); await runtime.initialize();
    const restored = await runtime.snapshot(); assert(restored.projects[0]!.tasks.every(task => task.stage === 'complete'));
    const report = { status: 'passed', provider, dataDirectory, repository: project.repositoryPath, intervals, tasks: restored.projects[0]!.tasks, checks: ['Independent provider calls overlap', 'Separate source clones and writable runtime directories', 'Distinct healthy preview ports', 'Dependent does not run at result/approval stage', 'Serial accepted integrations preserve both changes', 'Dependent starts on applied prerequisites', 'Final combined output correct', 'Restart preserves graph and all three completions'], primary: await git(project.repositoryPath, ['rev-parse', 'main']), completedAt: new Date().toISOString() };
    await mkdir('.bossbench-local', { recursive: true }); const file = path.resolve(`.bossbench-local/m2-${provider}-workflow.json`); await writeFile(file, JSON.stringify(report, null, 2));
    console.log(`PASS: M2 ${provider} parallel workflow\nReport: ${file}`);
  } finally { openWorkers(); await runtime.shutdown(); }
}
