import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunRequest, AppCommand, ProjectView, Task } from '../../contracts/src/index.js';
import { git, RepositoryService } from '../../git/src/index.js';
import { FakeAdapter } from '../../providers/src/fake.js';
import { RecordsStore } from '../../records/src/index.js';
import { BossbenchRuntime } from './index.js';
import { TaskWorkspaces } from './workspaces.js';
import { WorkspacePreparation } from './preparation.js';

type Input<T> = T extends unknown ? Omit<T, 'commandId'> : never;
class PausableProvider extends FakeAdapter {
  requests: AgentRunRequest[] = [];
  holdRole?: AgentRunRequest['role'];
  partial = false;
  shutdownGate?: Promise<void>;
  override async run(request: AgentRunRequest) {
    this.requests.push(request);
    if (request.role === this.holdRole) {
      if (this.partial) await writeFile(join(request.cwd, 'partial.txt'), 'Keep this work.\n');
      request.onEvent?.({ type: 'usage', usage: { status: 'measured', totalTokens: 42 } });
      await new Promise<void>((_, reject) => {
        const stop = () => reject(new Error('Stopped by user.'));
        if (request.signal?.aborted) stop();
        else request.signal?.addEventListener('abort', stop, { once: true });
      }).catch(async error => { await this.shutdownGate; throw error; });
    }
    if (request.role === 'worker' && this.partial) {
      await git(request.cwd, ['add', 'partial.txt']);
      await git(request.cwd, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'Finish retained work']);
    }
    return super.run(request);
  }
}

describe('stopping and restarting retained tasks', () => {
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

  it.each(['moveToBacklog', 'cancelTask'] as const)('%s removes waiting work from the queue until an explicit start', async type => {
    const prerequisite = await create('Prerequisite', false);
    const task = await create(undefined, true, [prerequisite.id]);
    expect((await current(task.id)).execution).toBe('waiting');
    const command: AppCommand = { type, commandId: randomUUID(), projectId: project.id, taskId: task.id };
    await runtime.command(command); await runtime.command(command);
    expect((await runtime.snapshot()).scheduling?.queuedJobs).toBe(0);
    await restart(); await runtime.waitForIdle();
    expect(await current(task.id)).toMatchObject({ stage: type === 'cancelTask' ? 'cancelled' : 'backlog', execution: 'idle', runs: [], dependsOn: [prerequisite.id] });
    expect((await current(task.id)).waitingReason).toBeUndefined();
    expect(provider.requests).toHaveLength(0);
    await start(task);
    expect((await current(task.id)).execution).toBe('waiting');
  });

  it.each(['moveToBacklog', 'cancelTask'] as const)('%s retains the running worker’s plan and partial files across restart', async type => {
    provider.holdRole = 'worker'; provider.partial = true;
    const task = await create();
    await vi.waitFor(() => expect(provider.requests.some(request => request.role === 'worker')).toBe(true), { timeout: 15000 });
    await send({ type, projectId: project.id, taskId: task.id }); await runtime.waitForIdle();
    const paused = await current(task.id), worker = provider.requests.find(request => request.role === 'worker')!;
    expect(paused).toMatchObject({ stage: type === 'cancelTask' ? 'cancelled' : 'backlog', execution: 'idle', attention: 'none' });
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

  it.each(['moveToBacklog', 'cancelTask'] as const)('%s stops delegated work together and restarts the same tickets', async type => {
    provider.holdRole = 'worker'; const task = await create('Delegated demo');
    await vi.waitFor(() => expect(provider.requests.some(request => request.role === 'worker')).toBe(true), { timeout: 15000 });
    await send({ type, projectId: project.id, taskId: task.id }); await runtime.waitForIdle();
    const paused = (await runtime.snapshot()).projects[0]!.tasks;
    expect(paused).toHaveLength(4);
    expect(paused.every(item => item.stage === (type === 'cancelTask' ? 'cancelled' : 'backlog') && item.execution === 'idle')).toBe(true);
    const children = (await current(task.id)).childTaskIds;
    provider.holdRole = undefined; await restart(); await runtime.waitForIdle();
    expect((await runtime.snapshot()).scheduling).toMatchObject({ activeJobs: 0, queuedJobs: 0 });
    await start(task); await runtime.waitForIdle();
    const ready = await current(task.id);
    expect(ready.stage, ready.intervention?.prompt).toBe('results');
    expect(ready.childTaskIds).toEqual(children);
    expect(ready.result?.includedResults).toHaveLength(3);
  }, 90000);

  it('rejects restart while cancellation is still stopping a worker, then allows it after shutdown', async () => {
    provider.holdRole = 'worker';
    let release!: () => void;
    provider.shutdownGate = new Promise<void>(resolve => { release = resolve; });
    const task = await create();
    try {
      await vi.waitFor(() => expect(provider.requests.some(request => request.role === 'worker')).toBe(true), { timeout: 15000 });
      await send({ type: 'cancelTask', projectId: project.id, taskId: task.id });
      await expect(start(task)).rejects.toThrow(/processes to stop/);
      expect(await current(task.id)).toMatchObject({ stage: 'cancelled', execution: 'running' });
      expect(provider.requests.filter(request => request.role === 'worker')).toHaveLength(1);
    } finally { release(); }
    await runtime.waitForIdle(); provider.holdRole = undefined;
    await start(task); await runtime.waitForIdle();
    expect((await current(task.id)).stage).toBe('results');
  }, 60000);

  it('archives an attention task while another archive waits for its worker to stop', async () => {
    const question = await create('Ask me which accent color to use.');
    await runtime.waitForIdle();
    expect((await current(question.id)).intervention?.kind).toBe('question');

    provider.holdRole = 'worker';
    let release!: () => void;
    provider.shutdownGate = new Promise<void>(resolve => { release = resolve; });
    const task = await create();
    await vi.waitFor(() => expect(provider.requests.some(request => request.role === 'worker')).toBe(true), { timeout: 15000 });
    const worker = provider.requests.find(request => request.role === 'worker')!;
    const archive = send({ type: 'archiveTask', projectId: project.id, taskId: task.id });
    try {
      await vi.waitFor(() => expect(worker.signal?.aborted).toBe(true), { timeout: 15000 });
      const archived = await send({ type: 'archiveTask', projectId: project.id, taskId: question.id });
      expect(archived.projects[0]!.archives?.map(item => item.id)).toEqual([question.id]);
      await send({ type: 'restoreTask', projectId: project.id, taskId: question.id });
      expect(await current(task.id)).toMatchObject({ archiveState: 'archiving', execution: 'running' });
      expect((await runtime.snapshot()).scheduling?.activeJobs).toBe(1);
    } finally {
      release();
      await archive;
    }
    const settled = await runtime.snapshot();
    expect(settled.scheduling?.activeJobs).toBe(0);
    expect(settled.projects[0]!.tasks.map(item => item.id)).toEqual([question.id]);
    expect(settled.projects[0]!.archives?.map(item => item.id)).toEqual([task.id]);
    expect(settled.projects[0]!.archivedRuns?.at(-1)).toMatchObject({ role: 'worker', status: 'interrupted', usage: { status: 'partial', totalTokens: 42 } });
  }, 60000);

  it('leaves a task available for another archive attempt if the initial save fails', async () => {
    const task = await create(undefined, false);
    vi.spyOn(RecordsStore.prototype, 'save').mockRejectedValueOnce(new Error('Archive checkpoint unavailable'));
    const archive = () => send({ type: 'archiveTask', projectId: project.id, taskId: task.id });
    await expect(archive()).rejects.toThrow('Archive checkpoint unavailable');
    expect(await current(task.id)).toMatchObject({ archiveState: 'failed', stage: 'backlog' });
    expect((await archive()).projects[0]!.archives?.map(item => item.id)).toContain(task.id);
  });

  it('retries unfinished cleanup after restart without losing the restore point', async () => {
    const task = await create(undefined, false);
    const repo = project.repositoryPath;
    const service = new RepositoryService();
    const workspace = await new TaskWorkspaces(service).acquire(repo, join(directory, 'projects', project.id, 'workspaces', task.id), 'worker', await service.head(repo), {});
    vi.spyOn(RepositoryService.prototype, 'removeWorktree').mockRejectedValueOnce(new Error('Worktree is busy'));
    const archived = await send({ type: 'archiveTask', projectId: project.id, taskId: task.id });
    const restorePoint = archived.projects[0]!.archives![0]!.restoreCommit;
    await runtime.waitForIdle();
    expect(await git(repo, ['worktree', 'list', '--porcelain'])).toContain(workspace.path);
    await restart();
    await runtime.waitForIdle();
    expect(await git(repo, ['worktree', 'list', '--porcelain'])).not.toContain(workspace.path);
    expect((await runtime.snapshot()).projects[0]!.archives![0]!.restoreCommit).toBe(restorePoint);
    await send({ type: 'restoreTask', projectId: project.id, taskId: task.id });
    expect(await current(task.id)).toMatchObject({ stage: 'backlog', description: task.description });
  });

  it('drains a starting result preview before committing its task archive', async () => {
    const task = await create();
    await runtime.waitForIdle();
    await send({ type: 'updateRecipe', projectId: project.id, recipe: { check: [], preview: { command: 'node', args: ['server.mjs'] } } });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const prepare = vi.spyOn(WorkspacePreparation.prototype, 'prepare').mockImplementationOnce(async (_workspace, _recipe, _lease, signal) => {
      await gate;
      signal!.throwIfAborted();
    });
    const preview = runtime.getPreviewUrl(project.id, task.id).catch(error => error);
    try {
      await vi.waitFor(() => expect(prepare).toHaveBeenCalled(), { timeout: 10000 });
      const archive = send({ type: 'archiveTask', projectId: project.id, taskId: task.id });
      await vi.waitFor(() => expect(prepare.mock.calls[0]![3]?.aborted).toBe(true), { timeout: 10000 });
      expect(await current(task.id)).toMatchObject({ archiveState: 'archiving' });
      release();
      expect(await preview).toMatchObject({ name: 'AbortError' });
      expect((await archive).projects[0]!.archives?.map(item => item.id)).toContain(task.id);
    } finally { release(); }
  }, 60000);

  it('edits another task and resumes a restored worker while its archived checkout is still being removed', async () => {
    const other = await create('Independent backlog task', false);
    provider.holdRole = 'worker';
    const task = await create();
    await vi.waitFor(() => expect(provider.requests.some(request => request.role === 'worker')).toBe(true), { timeout: 15000 });
    const original = provider.requests.find(request => request.role === 'worker')!.cwd;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const remove = RepositoryService.prototype.removeWorktree;
    const cleanup = vi.spyOn(RepositoryService.prototype, 'removeWorktree').mockImplementation(async function (this: RepositoryService, repo, path) {
      await gate;
      await remove.call(this, repo, path);
    });
    const work = async () => {
      const archived = await send({ type: 'archiveTask', projectId: project.id, taskId: task.id });
      expect(archived.projects[0]!.archives?.map(item => item.id)).toContain(task.id);
      await vi.waitFor(() => expect(cleanup).toHaveBeenCalledWith(project.repositoryPath, original), { timeout: 10000 });
      const edit = await send({ type: 'updateTaskScheduling', projectId: project.id, taskId: other.id, dependsOn: [], resources: ['independent'] });
      expect(edit.projects[0]!.tasks.find(item => item.id === other.id)?.resources).toEqual(['independent']);
      const restored = await send({ type: 'restoreTask', projectId: project.id, taskId: task.id });
      expect(restored.projects[0]!.archivedRuns).toEqual([]);
      expect(restored.projects[0]!.tasks.find(item => item.id === task.id)?.runs.at(-1)?.status).toBe('interrupted');
      provider.holdRole = undefined;
      await send({ type: 'retryTask', projectId: project.id, taskId: task.id });
      await vi.waitFor(async () => expect((await current(task.id)).stage).toBe('results'), { timeout: 20000 });
    };
    // Bound the gate so a regression that queues a command behind cleanup fails
    // the test and still lets the runtime shut down.
    const timer = setTimeout(release, 45000);
    try {
      await work();
      const replacement = provider.requests.filter(request => request.role === 'worker').at(-1)!.cwd;
      expect(replacement).not.toBe(original);
      expect(await git(project.repositoryPath, ['worktree', 'list', '--porcelain'])).toContain(original);
      release();
      await runtime.waitForIdle();
      const remaining = await git(project.repositoryPath, ['worktree', 'list', '--porcelain']);
      expect(remaining).not.toContain(original);
      expect(remaining).toContain(replacement);
    } finally { clearTimeout(timer); release(); }
  }, 90000);

  it.each(['backlog', 'cancelled'] as const)('archives a %s task, restores its records, and starts it exactly once', async stage => {
    const task = await create(undefined, false);
    if (stage === 'cancelled') await send({ type: 'cancelTask', projectId: project.id, taskId: task.id });
    await send({ type: 'archiveTask', projectId: project.id, taskId: task.id });
    const archived = (await runtime.snapshot()).projects[0]!;
    expect(archived.tasks).toHaveLength(0);
    expect(archived.archives?.map(item => item.id)).toEqual([task.id]);
    await restart();
    await send({ type: 'restoreTask', projectId: project.id, taskId: task.id });
    expect(await current(task.id)).toMatchObject({ stage, execution: 'idle', description: task.description, runs: [] });
    expect(provider.requests).toHaveLength(0);
    const command: AppCommand = { type: 'startTask', commandId: randomUUID(), projectId: project.id, taskId: task.id };
    await runtime.command(command); await runtime.command(command); await runtime.waitForIdle();
    expect((await current(task.id)).stage).toBe('results');
    expect(provider.requests.filter(request => request.role === 'worker')).toHaveLength(1);
  }, 60000);

  it('resumes a cancelled combined integration with the exact accepted ticket results', async () => {
    const task = await create('Delegated demo'); await runtime.waitForIdle();
    const prepared = await current(task.id);
    expect(prepared.stage, prepared.intervention?.prompt).toBe('results');
    provider.holdRole = 'integrator';
    await send({ type: 'complete', projectId: project.id, taskId: task.id, resultId: prepared.result!.id });
    await vi.waitFor(() => expect(provider.requests.some(request => request.role === 'integrator')).toBe(true), { timeout: 15000 });
    await send({ type: 'cancelTask', projectId: project.id, taskId: task.id }); await runtime.waitForIdle();
    expect((await current(task.id)).stage).toBe('cancelled');
    provider.holdRole = undefined;
    await start(task); await runtime.waitForIdle();
    const completed = await current(task.id);
    expect(completed.stage, completed.intervention?.prompt).toBe('complete');
    expect(completed.result!.id).toBe(prepared.result!.id);
    for (const included of prepared.result!.includedResults!) {
      expect(await current(included.taskId)).toMatchObject({ stage: 'complete', result: { id: included.resultId } });
    }
    await expect(start(task)).rejects.toThrow(/already finished/);
  }, 120000);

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
