import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentAdapter, AppCommand, ProjectView, Task } from '../../packages/contracts/src/index.js';
import { git, RepositoryService } from '../../packages/git/src/index.js';
import { ProcessResources } from '../../packages/processes/src/index.js';
import { FakeAdapter } from '../../packages/providers/src/fake.js';
import { BossbenchRuntime, type RuntimeOptions } from '../../packages/runtime/src/index.js';

type CommandInput<T> = T extends unknown ? Omit<T, 'commandId'> : never;
describe('M2 scheduling recovery boundaries', () => {
  let directory: string; let runtime: BossbenchRuntime; let project: ProjectView;
  const runtimes = new Set<BossbenchRuntime>();
  async function start(options: Partial<RuntimeOptions> = {}) {
    const instance = new BossbenchRuntime({ dataDirectory: directory, adapters: [new FakeAdapter()], ...options });
    runtimes.add(instance); await instance.initialize(); return instance;
  }
  const send = (command: CommandInput<AppCommand>) => runtime.command({ ...command, commandId: randomUUID() } as AppCommand);
  async function current(taskId: string): Promise<Task> { return (await runtime.snapshot()).projects.find(item => item.id === project.id)!.tasks.find(task => task.id === taskId)!; }
  async function create(description: string, dependsOn: string[] = []): Promise<Task> {
    const snapshot = await send({ type: 'createTask', projectId: project.id, description, start: true, dependsOn });
    return snapshot.projects.find(item => item.id === project.id)!.tasks.at(-1)!;
  }
  async function prepare(description = 'Parallel demo: alpha'): Promise<Task> {
    const task = await create(description); await runtime.waitForIdle();
    const ready = await current(task.id); expect(ready.stage, ready.intervention?.prompt).toBe('results'); return ready;
  }
  async function complete(task: Task): Promise<Task> {
    await send({ type: 'complete', projectId: project.id, taskId: task.id, resultId: task.result!.id });
    await runtime.waitForIdle(); return current(task.id);
  }
  beforeEach(async () => {
    directory = await mkdtemp('/private/tmp/bossbench-scheduler-recovery-'); runtime = await start();
    project = (await send({ type: 'createSample', provider: 'fake' })).projects[0]!;
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const instance of runtimes) await instance.shutdown();
    runtimes.clear(); await rm(directory, { recursive: true, force: true });
  });

  it('rejects a dependency removed after admission checks but before the execution base is captured', async () => {
    const initial = await git(project.repositoryPath, ['rev-parse', 'main']);
    const parent = await complete(await prepare());
    expect(parent.stage).toBe('complete');
    const inspect = RepositoryService.prototype.inspect;
    let rewritten = false;
    vi.spyOn(RepositoryService.prototype, 'inspect').mockImplementation(async function (this: RepositoryService, repositoryPath) {
      if (!rewritten && repositoryPath === project.repositoryPath) {
        rewritten = true;
        // Simulate another Git client rewriting the fixture at this admission boundary.
        await git(repositoryPath, ['reset', '--hard', initial]);
      }
      return inspect.call(this, repositoryPath);
    });
    const child = await create('Parallel demo: beta', [parent.id]); await runtime.waitForIdle();
    expect(rewritten).toBe(true);
    const blocked = await current(child.id);
    expect(blocked.execution).toBe('blocked');
    expect(blocked.intervention?.prompt).toMatch(/dependency.*(verified|present|recover)/i);
    expect(blocked.runs).toHaveLength(0);
    expect(await git(project.repositoryPath, ['rev-parse', 'main'])).toBe(initial);
  }, 120000);

  it('finishes cancellation after preview startup aborts without leaving a running task or reserved slot', async () => {
    const server = path.join(project.repositoryPath, 'server.mjs');
    await writeFile(server, `await new Promise(resolve => setTimeout(resolve, 30000));\n${await readFile(server, 'utf8')}`);
    await git(project.repositoryPath, ['add', 'server.mjs']);
    await git(project.repositoryPath, ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '-m', 'Delay preview readiness for cancellation fixture']);
    let enteredPreview!: () => void;
    const entering = new Promise<void>(resolve => { enteredPreview = resolve; });
    const startPreview = ProcessResources.prototype.startPreview;
    vi.spyOn(ProcessResources.prototype, 'startPreview').mockImplementation(function (this: ProcessResources, options) {
      enteredPreview(); return startPreview.call(this, options);
    });
    const task = await create('Parallel demo: alpha'); await entering;
    await send({ type: 'cancelTask', projectId: project.id, taskId: task.id }); await runtime.waitForIdle();
    const cancelled = await current(task.id);
    expect(cancelled.stage).toBe('cancelled'); expect(cancelled.execution).toBe('idle');
    expect(cancelled.runs.some(run => run.status === 'running')).toBe(false);
    expect((await runtime.snapshot()).scheduling?.activeJobs).toBe(0);
    expect((await runtime.snapshot()).scheduling?.queuedJobs).toBe(0);
    expect(cancelled.result?.preview?.status).not.toBe('ready');
  }, 120000);

  it('retains an applied operation after receipt failure and rejects feedback that would erase its provenance', async () => {
    await runtime.shutdown();
    runtime = await start({ afterPublish: async () => { throw new Error('Injected failure before receipt'); } });
    const prepared = await prepare(); const failed = await complete(prepared);
    const applied = await git(project.repositoryPath, ['rev-parse', 'main']);
    expect(failed.stage).toBe('applying'); expect(failed.execution).toBe('blocked');
    expect(failed.operation?.appliedCommit).toBe(applied);
    expect(failed.intervention?.prompt).toMatch(/already applied/i);
    await expect(send({ type: 'requestChanges', projectId: project.id, taskId: prepared.id, feedback: 'Discard the supposed unapplied result.' })).rejects.toThrow(/already applied/i);
    const retained = await current(prepared.id);
    expect(retained.operation).toEqual(failed.operation);
    expect(retained.acceptedResultId).toBe(prepared.result!.id);
    await runtime.shutdown(); runtime = await start();
    const recovered = await current(prepared.id);
    expect(recovered.stage).toBe('complete'); expect(recovered.operation?.appliedCommit).toBe(applied);
    expect(recovered.runs.filter(run => run.role === 'integrator')).toHaveLength(1);
    expect(await git(project.repositoryPath, ['rev-list', '--count', 'main'])).toBe('2');
  }, 120000);

  it('keeps cancellation visibly blocked and capacity reserved when process release cannot confirm shutdown', async () => {
    let enteredWorker!: () => void;
    const entered = new Promise<void>(resolve => { enteredWorker = resolve; });
    let targetLease = '';
    const delegate = new FakeAdapter();
    const adapter: AgentAdapter = {
      id: 'fake', detect: () => delegate.detect(),
      async run(request) {
        if (request.role !== 'worker') return delegate.run(request);
        targetLease = request.env!.BOSSBENCH_RUN_ID!; enteredWorker();
        return new Promise((_, reject) => {
          const abort = () => reject(new Error('Worker acknowledged cancellation.'));
          if (request.signal?.aborted) abort(); else request.signal?.addEventListener('abort', abort, { once: true });
        });
      },
    };
    await runtime.shutdown(); runtime = await start({ adapters: [adapter] });
    const release = ProcessResources.prototype.release;
    vi.spyOn(ProcessResources.prototype, 'release').mockImplementation(function (this: ProcessResources, leaseId) {
      if (leaseId === targetLease) return Promise.reject(new Error('Injected unconfirmed owned-process shutdown.'));
      return release.call(this, leaseId);
    });
    const task = await create('Parallel demo: alpha'); await entered;
    await send({ type: 'cancelTask', projectId: project.id, taskId: task.id }); await runtime.waitForIdle();
    const blocked = await current(task.id);
    expect(blocked.stage).toBe('cancelled'); expect(blocked.execution).toBe('blocked'); expect(blocked.attention).toBe('recovery');
    expect(blocked.intervention?.prompt).toMatch(/not stopped|reserved|unconfirmed/i);
    expect(blocked.runs.find(run => run.role === 'worker')?.finishedAt).toBeUndefined();
    expect((await runtime.snapshot()).scheduling?.activeJobs).toBe(1);
    await expect(send({ type: 'cancelTask', projectId: project.id, taskId: task.id })).rejects.toThrow(/not been confirmed/i);
    expect((await current(task.id)).execution).toBe('blocked');
  }, 60000);
});
