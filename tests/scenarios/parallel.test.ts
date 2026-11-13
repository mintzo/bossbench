import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRunRequest, AgentRunResponse, AppCommand, ProjectView, Task } from '../../packages/contracts/src/index.js';
import { BossbenchRuntime } from '../../packages/runtime/src/index.js';
import { FakeAdapter } from '../../packages/providers/src/fake.js';
import { git } from '../../packages/git/src/index.js';

type Input<T> = T extends unknown ? Omit<T, 'commandId'> : never;
type Observation = { role: string; description: string; cwd: string; env?: Record<string,string>; start: number; end?: number };
class ObservedProvider extends FakeAdapter {
  observations: Observation[] = [];
  holdWorkers = false;
  holdIntegrations = false;
  private releases = new Set<() => void>();
  release(): void { this.holdWorkers = false; this.holdIntegrations = false; for (const resolve of this.releases) resolve(); this.releases.clear(); }
  override async run(request: AgentRunRequest): Promise<AgentRunResponse> {
    const observation: Observation = { role: request.role, description: String(request.context?.description ?? ''), cwd: request.cwd, env: request.env, start: Date.now() };
    this.observations.push(observation);
    try {
      if ((this.holdWorkers && request.role === 'worker') || (this.holdIntegrations && request.role === 'integrator')) await new Promise<void>((resolve, reject) => {
        const finish = () => { request.signal?.removeEventListener('abort', abort); this.releases.delete(finish); resolve(); };
        const abort = () => { request.signal?.removeEventListener('abort', abort); this.releases.delete(finish); reject(new Error('Observed provider stopped.')); };
        this.releases.add(finish); request.signal?.addEventListener('abort', abort, { once: true }); if (request.signal?.aborted) abort();
      });
      return await super.run(request);
    } finally { observation.end = Date.now(); }
  }
}
async function eventually(predicate: () => Promise<boolean> | boolean, message: string, timeout = 45000): Promise<void> {
  const until = Date.now() + timeout;
  while (!await predicate()) { if (Date.now() >= until) throw new Error(message); await new Promise(resolve => setTimeout(resolve, 25)); }
}

describe('M2 parallel ticket execution', () => {
  let directory: string, runtime: BossbenchRuntime, project: ProjectView, provider: ObservedProvider;
  const instances = new Set<BossbenchRuntime>();
  async function start() { const instance = new BossbenchRuntime({ dataDirectory: directory, adapters: [provider] }); instances.add(instance); await instance.initialize(); return instance; }
  const send = (command: Input<AppCommand>) => runtime.command({ ...command, commandId: randomUUID() } as AppCommand);
  async function task(taskId: string): Promise<Task> { return (await runtime.snapshot()).projects.find(item => item.id === project.id)!.tasks.find(item => item.id === taskId)!; }
  async function create(description: string, extra: { start?: boolean; dependsOn?: string[]; resources?: string[] } = {}): Promise<Task> {
    const snapshot = await send({ type: 'createTask', projectId: project.id, description, start: extra.start ?? true, dependsOn: extra.dependsOn, resources: extra.resources });
    return snapshot.projects.find(item => item.id === project.id)!.tasks.at(-1)!;
  }
  async function complete(prepared: Task): Promise<void> { const latest = await task(prepared.id); await send({ type: 'complete', projectId: project.id, taskId: prepared.id, resultId: latest.result!.id }); }
  beforeEach(async () => {
    directory = await mkdtemp('/private/tmp/bossbench-m2-'); provider = new ObservedProvider(); runtime = await start();
    project = (await send({ type: 'createSample', provider: 'fake' })).projects[0]!;
  });
  afterEach(async () => { provider.release(); for (const instance of instances) await instance.shutdown(); instances.clear(); await rm(directory, { recursive: true, force: true }); });

  it('overlaps independent workers, isolates previews and data, then dispatches a dependent only after both verified integrations', async () => {
    provider.holdWorkers = true;
    const alpha = await create('Parallel demo: alpha'); const beta = await create('Parallel demo: beta');
    const combined = await create('Parallel demo: combined', { dependsOn: [alpha.id, beta.id] });
    await eventually(() => provider.observations.filter(run => run.role === 'worker').length === 2, 'Two workers did not run concurrently.');
    const active = provider.observations.filter(run => run.role === 'worker');
    expect(new Set(active.map(run => run.cwd)).size).toBe(2);
    const dataPaths = active.map(run => run.env?.BOSSBENCH_RUN_DATA_DIR);
    expect(dataPaths.every(Boolean)).toBe(true); expect(new Set(dataPaths).size).toBe(2);
    await Promise.all(dataPaths.map((dir, index) => writeFile(path.join(dir!, 'same-database-name.txt'), String(index))));
    expect(await Promise.all(dataPaths.map(dir => readFile(path.join(dir!, 'same-database-name.txt'), 'utf8')))).toEqual(['0', '1']);
    expect((await task(combined.id)).runs).toHaveLength(0);
    expect((await task(combined.id)).waitingReason).toMatch(/depend|waiting|complete/i);
    provider.release(); await runtime.waitForIdle();
    const a = await task(alpha.id), b = await task(beta.id);
    expect(a.stage, a.intervention?.prompt).toBe('results'); expect(b.stage, b.intervention?.prompt).toBe('results');
    expect(active[0]!.start < active[1]!.end! && active[1]!.start < active[0]!.end!).toBe(true);
    expect(a.result!.preview?.status).toBe('ready'); expect(b.result!.preview?.status).toBe('ready');
    expect(a.result!.preview!.url).not.toBe(b.result!.preview!.url);
    expect((await fetch(a.result!.preview!.url!)).ok).toBe(true); expect((await fetch(b.result!.preview!.url!)).ok).toBe(true);
    await send({ type: 'approve', projectId: project.id, taskId: alpha.id, resultId: a.result!.id }); await runtime.waitForIdle();
    expect((await task(combined.id)).runs).toHaveLength(0);
    await Promise.all([complete(a), complete(b)]); await runtime.waitForIdle();
    const doneA = await task(a.id), doneB = await task(b.id), preparedCombined = await task(combined.id);
    expect(doneA.stage, doneA.intervention?.prompt).toBe('complete'); expect(doneB.stage, doneB.intervention?.prompt).toBe('complete');
    expect(doneA.acceptedResultId).toBe(a.result!.id); expect(doneB.acceptedResultId).toBe(b.result!.id);
    expect(preparedCombined.stage, preparedCombined.intervention?.prompt).toBe('results');
    for (const prerequisite of [doneA, doneB]) expect(await git(project.repositoryPath, ['merge-base', '--is-ancestor', prerequisite.operation!.appliedCommit!, preparedCombined.result!.baseCommit])).toBe('');
    const integrations = provider.observations.filter(run => run.role === 'integrator');
    expect(integrations).toHaveLength(2); expect(integrations[1]!.start).toBeGreaterThanOrEqual(integrations[0]!.end!);
    await complete(preparedCombined); await runtime.waitForIdle();
    expect((await task(combined.id)).stage).toBe('complete');
    expect(await readFile(path.join(project.repositoryPath, 'combined.txt'), 'utf8')).toMatch(/alpha/i);
    expect(await readFile(path.join(project.repositoryPath, 'combined.txt'), 'utf8')).toMatch(/beta/i);
    expect(await git(project.repositoryPath, ['rev-list', '--count', 'main'])).toBe('4');
  }, 240000);

  it('holds a shared resource without occupying another slot and allows unrelated work through', async () => {
    provider.holdWorkers = true;
    const alpha = await create('Parallel demo: alpha', { resources: ['shared-demo-database'] });
    await eventually(() => provider.observations.some(run => run.role === 'worker'), 'First worker did not start.');
    const beta = await create('Parallel demo: beta', { resources: ['shared-demo-database'] });
    const independent = await create('Prepare a nonvisual written report.');
    await eventually(async () => (await task(independent.id)).stage === 'validation' || provider.observations.filter(run => run.role === 'worker').length === 2, 'Unrelated work was starved by a resource waiter.');
    expect((await task(beta.id)).runs).toHaveLength(0); expect((await task(beta.id)).waitingReason).toMatch(/resource|shared/i);
    expect(provider.observations.filter(run => run.role === 'worker').some(run => run.description.includes('beta'))).toBe(false);
    provider.release(); await runtime.waitForIdle();
    expect((await task(alpha.id)).stage).toBe('results'); expect((await task(beta.id)).stage).toBe('results');
    const workers = provider.observations.filter(run => run.role === 'worker');
    const first = workers.find(run => run.description.includes('alpha'))!, second = workers.find(run => run.description.includes('beta'))!;
    expect(second.start).toBeGreaterThanOrEqual(first.end!);
  }, 120000);

  it('rejects cyclic and missing dependencies without changing durable task intent', async () => {
    const a = await create('Parallel demo: alpha', { start: false }); const b = await create('Parallel demo: beta', { start: false, dependsOn: [a.id] });
    await expect(send({ type: 'updateTaskScheduling', projectId: project.id, taskId: a.id, dependsOn: [b.id], resources: [] })).rejects.toThrow(/cycl/i);
    await expect(create('Invalid dependent', { dependsOn: ['missing-task'] })).rejects.toThrow(/missing|unknown|not found|exist/i);
    await expect(send({ type: 'updateTaskScheduling', projectId: project.id, taskId: a.id, dependsOn: [a.id], resources: [] })).rejects.toThrow(/itself|self|cycl/i);
    expect((await task(a.id)).dependsOn ?? []).toEqual([]);
    expect((await runtime.snapshot()).projects[0]!.tasks).toHaveLength(2);
    await runtime.shutdown(); runtime = await start();
    expect((await task(a.id)).dependsOn ?? []).toEqual([]); expect((await task(b.id)).dependsOn).toEqual([a.id]);
  }, 60000);

  it('respects a global and provider cap across projects, and cancellation frees a slot only after stop', async () => {
    await send({ type: 'updateScheduling', projectId: project.id, projectLimit: 2, globalLimit: 1, providerLimits: { fake: 1 } });
    provider.holdWorkers = true; const first = await create('Parallel demo: alpha');
    await eventually(() => provider.observations.some(run => run.role === 'worker'), 'First worker did not start.');
    const secondProject = (await send({ type: 'createSample', provider: 'fake' })).projects.find(item => item.id !== project.id)!;
    const snapshot = await send({ type: 'createTask', projectId: secondProject.id, description: 'Parallel demo: beta', start: true });
    const secondId = snapshot.projects.find(item => item.id === secondProject.id)!.tasks[0]!.id;
    await eventually(async () => !!(await runtime.snapshot()).projects.find(item => item.id === secondProject.id)!.tasks[0]!.waitingReason, 'No capacity waiting reason.');
    expect((await runtime.snapshot()).projects.find(item => item.id === secondProject.id)!.tasks[0]!.runs).toHaveLength(0);
    await send({ type: 'cancelTask', projectId: project.id, taskId: first.id });
    await eventually(() => provider.observations.filter(run => run.role === 'worker').length === 2, 'Cancellation did not release capacity.');
    const workers = provider.observations.filter(run => run.role === 'worker'); expect(workers[1]!.start).toBeGreaterThanOrEqual(workers[0]!.end!);
    provider.release(); await runtime.waitForIdle();
    expect((await task(first.id)).stage).toBe('cancelled');
    expect((await runtime.snapshot()).projects.find(item => item.id === secondProject.id)!.tasks.find(item => item.id === secondId)!.stage).toBe('results');
    await runtime.shutdown(); runtime = await start();
    expect((await runtime.snapshot()).scheduling?.globalLimit).toBe(1);
    expect((await runtime.snapshot()).scheduling?.providerLimits.fake).toBe(1);
  }, 120000);

  it('releases the integration queue after a blocked accepted change so an independent completion proceeds', async () => {
    const a = await create('Parallel demo: alpha'); const b = await create('Parallel demo: beta'); await runtime.waitForIdle();
    await writeFile(path.join(project.repositoryPath, 'alpha.txt'), 'A different external alpha result\n');
    await git(project.repositoryPath, ['add', 'alpha.txt']); await git(project.repositoryPath, ['-c', 'commit.gpgSign=false', '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'External conflicting alpha']);
    await Promise.all([complete(a), complete(b)]); await runtime.waitForIdle();
    expect((await task(a.id)).execution).toBe('blocked');
    expect((await task(b.id)).stage, (await task(b.id)).intervention?.prompt).toBe('complete');
    expect(await readFile(path.join(project.repositoryPath, 'alpha.txt'), 'utf8')).toBe('A different external alpha result\n');
    expect(await readFile(path.join(project.repositoryPath, 'beta.txt'), 'utf8')).toMatch(/beta/i);
  }, 150000);

  it('preserves a waiting dependency through restart and never duplicates an interrupted worker', async () => {
    provider.holdWorkers = true;
    const a = await create('Parallel demo: alpha'); const b = await create('Parallel demo: beta', { dependsOn: [a.id] });
    await eventually(() => provider.observations.some(run => run.role === 'worker'), 'Worker did not start.');
    await runtime.shutdown(); provider.release(); runtime = await start(); await runtime.waitForIdle();
    expect((await task(a.id)).execution).toBe('interrupted'); expect((await task(b.id)).runs).toHaveLength(0);
    expect((await task(b.id)).dependsOn).toEqual([a.id]);
    expect(provider.observations.filter(run => run.role === 'worker')).toHaveLength(1);
    await send({ type: 'retryTask', projectId: project.id, taskId: a.id }); await runtime.waitForIdle();
    await complete(await task(a.id)); await runtime.waitForIdle();
    expect((await task(b.id)).stage, (await task(b.id)).intervention?.prompt).toBe('results');
    expect((await task(b.id)).runs.filter(run => run.role === 'worker')).toHaveLength(1);
  }, 150000);
});
