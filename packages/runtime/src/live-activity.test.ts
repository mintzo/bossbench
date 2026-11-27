import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunRequest, AppCommand } from '../../contracts/src/index.js';
import { FakeAdapter } from '../../providers/src/fake.js';
import { BossbenchRuntime } from './index.js';

class ObservedProvider extends FakeAdapter {
  requests: AgentRunRequest[] = [];
  private workerDidStart!: (request: AgentRunRequest) => void;
  readonly workerStarted = new Promise<AgentRunRequest>(resolve => { this.workerDidStart = resolve; });
  release?: () => void;
  override async run(request: AgentRunRequest) {
    this.requests.push(request);
    if (request.role === 'worker') {
      await new Promise<void>((resolve, reject) => {
        const abort = () => { request.signal?.removeEventListener('abort', abort); reject(new Error('Interrupted')); };
        this.release = () => { request.signal?.removeEventListener('abort', abort); resolve(); };
        request.signal?.addEventListener('abort', abort, { once: true });
        if (request.signal?.aborted) abort();
        else this.workerDidStart(request);
      });
    }
    return super.run(request);
  }
}
type Input<T> = T extends unknown ? Omit<T, 'commandId'> : never;
describe('live ticket observations', () => {
  let root: string, runtime: BossbenchRuntime, provider: ObservedProvider, projectId: string;
  const send = (input: Input<AppCommand>) => runtime.command({ ...input, commandId: randomUUID() } as AppCommand);
  beforeEach(async () => {
    root = await mkdtemp('/private/tmp/bossbench-live-activity-'); provider = new ObservedProvider();
    runtime = new BossbenchRuntime({ dataDirectory: join(root, 'data'), adapters: [provider] }); await runtime.initialize();
    projectId = (await send({ type: 'createSample', provider: 'fake' })).projects[0].id;
    await send({ type: 'updateRecipe', projectId, recipe: { prepare: [{ command: 'node', args: ['-e', 'console.log("setup")'] }], check: [{ command: 'node', args: ['-e', 'console.log("check")'] }] } });
  });
  afterEach(async () => { await runtime.shutdown(); await rm(root, { recursive: true, force: true }); });
  async function start() {
    const taskId = (await send({ type: 'createTask', projectId, description: 'Prepare a nonvisual written report.', start: true })).projects[0].tasks.at(-1)!.id;
    return { taskId, request: await provider.workerStarted };
  }
  it('streams observations without extra provider calls, saved revisions, or prompt content', async () => {
    const { taskId, request } = await start();
    const before = (await runtime.snapshot()).projects[0];
    const notifications: unknown[] = []; const unsubscribe = runtime.subscribe(snapshot => notifications.push(snapshot));
    for (let i = 0; i < 200; i++) request.onEvent!({ type: 'progress', text: 'Private response text' });
    request.onEvent!({ type: 'tool', activity: { id: 'shell', label: 'Running command', detail: 'npm test', status: 'running' } });
    await vi.waitFor(() => expect(notifications.length).toBeGreaterThan(0), { timeout: 2000 });
    const during = (await runtime.snapshot()).projects[0]; unsubscribe();
    expect(during.revision).toBe(before.revision);
    expect(during.tasks[0].history).toEqual(before.tasks[0].history);
    expect(during.taskActivity![taskId].entries).toEqual(expect.arrayContaining([expect.objectContaining({ label: 'Running command', detail: 'npm test', status: 'running' }), expect.objectContaining({ label: 'Preparing workspace', status: 'complete' })]));
    expect(JSON.stringify(during.taskActivity)).not.toContain('Private response text');
    expect(notifications.length).toBeLessThan(5);
    for (let i = 0; i < 10; i++) await runtime.snapshot();
    expect(provider.requests.map(request => request.role)).toEqual(['boss', 'worker']);
    provider.release!(); await runtime.waitForIdle();
    const done = (await runtime.snapshot()).projects[0];
    expect(done.tasks[0].stage).toBe('results');
    expect(done.taskActivity![taskId].entries.some(entry => entry.status === 'running')).toBe(false);
    const task = done.tasks[0];
    const check = task.result!.checks[0];
    const command = task.timing!.commands.find(item => item.id === check.commandTimingId);
    expect(command).toMatchObject({ category: 'check', status: 'complete', environment: { platform: process.platform, arch: process.arch } });
    expect(done.taskActivity![taskId].entries.find(entry => entry.id === command?.id)).toMatchObject({ label: 'Running project command', status: 'complete', output: check.output });
    const setup = task.timing!.commands.find(item => item.category === 'setup' && item.command.startsWith('node '));
    expect(done.taskActivity![taskId].entries.find(entry => entry.id === setup?.id)?.output).toContain('setup');
    expect(provider.requests.map(request => request.role)).toEqual(['boss', 'worker', 'reviewer']);
    expect(provider.requests.some(request => JSON.stringify(request.context).includes('taskActivity'))).toBe(false);
    await runtime.shutdown();
    runtime = new BossbenchRuntime({ dataDirectory: join(root, 'data'), adapters: [provider] }); await runtime.initialize();
    expect((await runtime.snapshot()).projects[0].taskActivity).toEqual({});
  }, 60_000);
  it('stops activity on cancellation and ignores late events', async () => {
    const { taskId, request } = await start();
    request.onEvent!({ type: 'tool', activity: { id: 'read', label: 'Reading file', status: 'running' } });
    await send({ type: 'cancelTask', projectId, taskId }); await runtime.waitForIdle();
    request.onEvent!({ type: 'tool', activity: { id: 'late', label: 'Late update', status: 'running' } });
    const project = (await runtime.snapshot()).projects[0];
    expect(project.tasks[0]).toMatchObject({ stage: 'cancelled', execution: 'idle' });
    expect(project.taskActivity![taskId].entries.some(entry => entry.status === 'running' || entry.label === 'Late update')).toBe(false);
  });
});
