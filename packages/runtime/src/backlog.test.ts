import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunRequest, AppCommand, ProjectView, Task } from '../../contracts/src/index.js';
import { git } from '../../git/src/index.js';
import { FakeAdapter } from '../../providers/src/fake.js';
import { BossbenchRuntime } from './index.js';

type Input<T> = T extends unknown ? Omit<T, 'commandId'> : never;
class PausableProvider extends FakeAdapter {
  requests: AgentRunRequest[] = [];
  holdRole?: AgentRunRequest['role'];
  partial = false;
  override async run(request: AgentRunRequest) {
    this.requests.push(request);
    if (request.role === this.holdRole) {
      if (this.partial) await writeFile(join(request.cwd, 'partial.txt'), 'Keep this work.\n');
      request.onEvent?.({ type: 'usage', usage: { status: 'measured', totalTokens: 42 } });
      await new Promise<void>((_, reject) => {
        const stop = () => reject(new Error('Stopped by user.'));
        if (request.signal?.aborted) stop();
        else request.signal?.addEventListener('abort', stop, { once: true });
      });
    }
    if (request.role === 'worker' && this.partial) {
      await git(request.cwd, ['add', 'partial.txt']);
      await git(request.cwd, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'Finish retained work']);
    }
    return super.run(request);
  }
}

describe('moving in-progress tasks back to backlog', () => {
  let directory: string, runtime: BossbenchRuntime, provider: PausableProvider, project: ProjectView;
  const send = (command: Input<AppCommand>) => runtime.command({ ...command, commandId: randomUUID() } as AppCommand);
  const current = async (id: string) => (await runtime.snapshot()).projects[0]!.tasks.find(task => task.id === id)!;
  const move = (task: Task) => send({ type: 'moveToBacklog', projectId: project.id, taskId: task.id });
  const start = (task: Task) => send({ type: 'startTask', projectId: project.id, taskId: task.id });
  async function create(description = 'Prepare a nonvisual written report.', start = true, dependsOn: string[] = []) {
    return (await send({ type: 'createTask', projectId: project.id, description, start, dependsOn })).projects[0]!.tasks.at(-1)!;
  }
  async function restart() {
    await runtime.shutdown();
    runtime = new BossbenchRuntime({ dataDirectory: directory, adapters: [provider] });
    await runtime.initialize();
  }
  beforeEach(async () => {
    directory = await mkdtemp('/private/tmp/bossbench-backlog-'); provider = new PausableProvider();
    runtime = new BossbenchRuntime({ dataDirectory: directory, adapters: [provider] });
    await runtime.initialize(); project = (await send({ type: 'createSample', provider: 'fake' })).projects[0]!;
    await send({ type: 'updateRecipe', projectId: project.id, recipe: { check: [] } });
  });
  afterEach(async () => { vi.restoreAllMocks(); await runtime.shutdown(); await rm(directory, { recursive: true, force: true }); });

  it('removes waiting work from the queue, persists it across restart, and requires an explicit start', async () => {
    const prerequisite = await create('Prerequisite', false);
    const task = await create(undefined, true, [prerequisite.id]);
    expect((await current(task.id)).execution).toBe('waiting');
    const command: AppCommand = { type: 'moveToBacklog', commandId: randomUUID(), projectId: project.id, taskId: task.id };
    await runtime.command(command); await runtime.command(command);
    expect((await runtime.snapshot()).scheduling?.queuedJobs).toBe(0);
    await restart(); await runtime.waitForIdle();
    expect(await current(task.id)).toMatchObject({ stage: 'backlog', execution: 'idle', runs: [], dependsOn: [prerequisite.id] });
    expect((await current(task.id)).waitingReason).toBeUndefined();
    expect(provider.requests).toHaveLength(0);
    await start(task);
    expect((await current(task.id)).execution).toBe('waiting');
  });

  it('stops a running worker and resumes its saved plan and partial files after restart', async () => {
    provider.holdRole = 'worker'; provider.partial = true;
    const task = await create();
    await vi.waitFor(() => expect(provider.requests.some(request => request.role === 'worker')).toBe(true), { timeout: 15000 });
    await move(task); await runtime.waitForIdle();
    const paused = await current(task.id), worker = provider.requests.find(request => request.role === 'worker')!;
    expect(paused).toMatchObject({ stage: 'backlog', execution: 'idle', attention: 'none' });
    expect(paused.intervention).toBeUndefined();
    expect(paused.runs.at(-1)).toMatchObject({ status: 'interrupted', usage: { status: 'partial', totalTokens: 42 } });
    expect(await readFile(join(worker.cwd, 'partial.txt'), 'utf8')).toBe('Keep this work.\n');
    expect((await runtime.snapshot()).scheduling).toMatchObject({ activeJobs: 0, queuedJobs: 0 });
    provider.holdRole = undefined; await restart(); await runtime.waitForIdle();
    expect(provider.requests.filter(request => request.role === 'worker')).toHaveLength(1);
    await start(task); await runtime.waitForIdle();
    expect((await current(task.id)).stage).toBe('results');
    expect(provider.requests.filter(request => request.role === 'boss')).toHaveLength(1);
    expect(provider.requests.filter(request => request.role === 'worker').map(request => request.cwd)).toEqual([worker.cwd, worker.cwd]);
    expect(await git(worker.cwd, ['show', 'HEAD:partial.txt'])).toBe('Keep this work.');
    expect(await git(project.repositoryPath, ['status', '--porcelain'])).toBe('');
  }, 60000);

  it('defers unanswered questions and asks again when the task is restarted', async () => {
    const task = await create('Add a signup form. Ask me which accent color to use.');
    await runtime.waitForIdle(); const question = (await current(task.id)).intervention!;
    await move(task);
    expect((await current(task.id)).intervention).toBeUndefined();
    await expect(send({ type: 'answer', projectId: project.id, taskId: task.id, interventionId: question.id, answer: 'Blue' })).rejects.toThrow(/no longer waiting/);
    await start(task); await runtime.waitForIdle();
    expect((await current(task.id)).intervention).toMatchObject({ kind: 'question', prompt: question.prompt });
    expect(provider.requests.some(request => request.role === 'worker')).toBe(false);
  });

  it('pauses delegated work together and resumes the same tickets when starting the outcome', async () => {
    provider.holdRole = 'worker'; const task = await create('Delegated demo');
    await vi.waitFor(() => expect(provider.requests.some(request => request.role === 'worker')).toBe(true), { timeout: 15000 });
    await move(task); await runtime.waitForIdle();
    const paused = (await runtime.snapshot()).projects[0]!.tasks;
    expect(paused).toHaveLength(4);
    expect(paused.every(item => item.stage === 'backlog' && item.execution === 'idle')).toBe(true);
    const children = (await current(task.id)).childTaskIds;
    provider.holdRole = undefined; await restart(); await runtime.waitForIdle();
    expect((await runtime.snapshot()).scheduling).toMatchObject({ activeJobs: 0, queuedJobs: 0 });
    await start(task); await runtime.waitForIdle();
    const ready = await current(task.id);
    expect(ready.stage, ready.intervention?.prompt).toBe('results');
    expect(ready.childTaskIds).toEqual(children);
    expect(ready.result?.includedResults).toHaveLength(3);
  }, 90000);

  it('rejects results, cancelled tasks, and accepted integrations without changing their state', async () => {
    const task = await create(); await runtime.waitForIdle();
    const ready = await current(task.id);
    await expect(move(ready)).rejects.toThrow(/Only in-progress/);
    expect(await current(task.id)).toEqual(ready);
    provider.holdRole = 'integrator';
    await send({ type: 'complete', projectId: project.id, taskId: task.id, resultId: ready.result!.id });
    await expect(move(task)).rejects.toThrow(/Only in-progress/);
    expect((await current(task.id)).stage).toBe('applying');
    const cancelled = await create('Later', false);
    await send({ type: 'cancelTask', projectId: project.id, taskId: cancelled.id });
    await expect(move(cancelled)).rejects.toThrow(/Only in-progress/);
    expect((await current(cancelled.id)).stage).toBe('cancelled');
  });
});
