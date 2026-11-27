import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentAdapter, AppCommand, ProjectView, Task } from '../../packages/contracts/src/index.js';
import { git } from '../../packages/git/src/index.js';
import { FakeAdapter } from '../../packages/providers/src/fake.js';
import { RecordsStore } from '../../packages/records/src/index.js';
import { BossbenchRuntime, type RuntimeOptions } from '../../packages/runtime/src/index.js';

type WithoutCommandId<T> = T extends unknown ? Omit<T, 'commandId'> : never;

describe('M1 complete outcome acceptance', () => {
  let directory: string;
  let runtime: BossbenchRuntime;
  let project: ProjectView;
  const runtimes = new Set<BossbenchRuntime>();

  async function start(options: Partial<RuntimeOptions> = {}): Promise<BossbenchRuntime> {
    const instance = new BossbenchRuntime({ dataDirectory: directory, adapters: [new FakeAdapter()], ...options });
    runtimes.add(instance);
    await instance.initialize();
    return instance;
  }
  function send(command: WithoutCommandId<AppCommand>) {
    return runtime.command({ ...command, commandId: randomUUID() } as AppCommand);
  }
  async function current(taskId: string): Promise<Task> {
    const snapshot = await runtime.snapshot();
    const item = snapshot.projects.find(item => item.id === project.id)?.tasks.find(task => task.id === taskId);
    if (!item) throw new Error(`Task ${taskId} was not found in the recovered project.`);
    return item;
  }
  async function create(description: string, shouldStart = true): Promise<Task> {
    const snapshot = await send({ type: 'createTask', projectId: project.id, description, start: shouldStart });
    const task = snapshot.projects.find(item => item.id === project.id)!.tasks.at(-1)!;
    await runtime.waitForIdle();
    return current(task.id);
  }
  async function resultReady(): Promise<Task> {
    const task = await create('Add newsletter signup with a blue accent.');
    expect(task.stage, task.intervention?.prompt).toBe('results');
    expect(task.evidence).toBe('ready');
    expect(task.result?.writtenResult).toMatch(/email form/i);
    expect(task.result?.checks.every(check => check.status === 'passed')).toBe(true);
    return task;
  }
  async function complete(task: Task): Promise<Task> {
    await send({ type: 'complete', projectId: project.id, taskId: task.id, resultId: task.result!.id });
    await runtime.waitForIdle();
    return current(task.id);
  }

  beforeEach(async () => {
    directory = await mkdtemp('/private/tmp/bossbench-runtime-');
    runtime = await start();
    project = (await send({ type: 'createSample', provider: 'fake' })).projects[0];
  });
  afterEach(async () => {
    for (const instance of runtimes) await instance.shutdown();
    runtimes.clear();
    await rm(directory, { recursive: true, force: true });
  });

  it('stores backlog intent without launching any run or changing application history', async () => {
    const original = await git(project.repositoryPath, ['rev-parse', 'main']);
    const task = await create('Add newsletter signup later.', false);
    expect(task.stage).toBe('backlog');
    expect(task.execution).toBe('idle');
    expect(task.runs).toEqual([]);
    expect(task.result).toBeUndefined();
    expect(await git(project.repositoryPath, ['rev-parse', 'main'])).toBe(original);
    await runtime.shutdown();
    runtime = await start();
    expect((await current(task.id)).runs).toEqual([]);
    expect((await current(task.id)).stage).toBe('backlog');
  }, 60000);

  it('restores a necessary question and processes its replayed answer exactly once', async () => {
    const task = await create('Add newsletter signup with an accent color');
    expect(task.execution).toBe('waiting');
    expect(task.intervention?.kind).toBe('question');
    expect(task.runs.map(run => run.role)).toEqual(['boss']);
    const question = task.intervention!;
    await runtime.shutdown();
    runtime = await start();
    const recovered = await current(task.id);
    expect(recovered.intervention).toEqual(question);
    expect(recovered.runs).toEqual(task.runs);
    const answer: AppCommand = { type: 'answer', commandId: randomUUID(), projectId: project.id, taskId: task.id, interventionId: question.id, answer: 'Green' };
    await runtime.command(answer);
    await runtime.command(answer);
    await runtime.waitForIdle();
    const ready = await current(task.id);
    expect(ready.stage, ready.intervention?.prompt).toBe('results');
    expect(ready.answers).toEqual([{ question: question.prompt, answer: 'Green', interventionId: question.id }]);
    expect(ready.runs.filter(run => run.role === 'worker')).toHaveLength(1);
    expect(ready.runs.filter(run => run.role === 'reviewer')).toHaveLength(1);
    expect((await runtime.snapshot()).projects[0].tasks).toHaveLength(1);
    const resultHtml = await git(project.repositoryPath, ['show', `${ready.result!.sourceCommit}:index.html`]);
    expect(resultHtml).toContain('#16794b');
  }, 120000);

  it('resumes a saved checkout question automatically on restart', async () => {
    const task = await create('Prepare a nonvisual written report.', false);
    await runtime.shutdown();
    const store = new RecordsStore(project.repositoryPath, path.join(directory, 'legacy-records'));
    const record = (await store.load())!;
    const pending = record.tasks[0];
    pending.stage = 'planning';
    pending.execution = 'waiting';
    pending.attention = 'question';
    pending.intervention = {
      id: randomUUID(), kind: 'question', createdAt: pending.updatedAt,
      prompt: 'Your checkout has uncommitted changes. Start from the last committed revision, leaving those edits untouched? To include them, commit them first and then answer.',
      choices: ['Start from the last commit'],
    };
    record.revision++;
    await store.save(record, 'Save legacy checkout question');
    await writeFile(path.join(project.repositoryPath, 'local-notes.txt'), 'User draft');
    runtime = await start();
    await runtime.waitForIdle();
    const ready = await current(task.id);
    expect(ready.stage, ready.intervention?.prompt).toBe('results');
    expect(ready.answers).toEqual([]);
    expect(await readFile(path.join(project.repositoryPath, 'local-notes.txt'), 'utf8')).toBe('User draft');
  }, 120000);

  it('keeps primary unchanged until direct Complete and applies the selected result once without opening evidence', async () => {
    const original = await git(project.repositoryPath, ['rev-parse', 'main']);
    const task = await resultReady();
    expect(await git(project.repositoryPath, ['rev-parse', 'main'])).toBe(original);
    expect(await readFile(path.join(project.repositoryPath, 'index.html'), 'utf8')).not.toContain('bossbench-signup');
    const command: AppCommand = { type: 'complete', commandId: randomUUID(), projectId: project.id, taskId: task.id, resultId: task.result!.id };
    const applying = await runtime.command(command);
    expect(applying.projects[0].tasks[0].stage).toBe('applying');
    await runtime.command(command);
    await runtime.waitForIdle();
    const done = await current(task.id);
    expect(done.stage, done.intervention?.prompt).toBe('complete');
    expect(done.acceptedResultId).toBe(task.result!.id);
    expect(done.operation?.status).toBe('applied');
    expect(done.operation?.sourceCommit).toBe(task.result!.sourceCommit);
    expect(done.operation?.appliedCommit).toBe(await git(project.repositoryPath, ['rev-parse', 'main']));
    expect(done.runs.filter(run => run.role === 'integrator')).toHaveLength(1);
    expect(await git(project.repositoryPath, ['rev-list', '--count', 'main'])).toBe('2');
    expect(await readFile(path.join(project.repositoryPath, 'index.html'), 'utf8')).toContain('bossbench-signup');
    expect(await git(project.repositoryPath, ['status', '--porcelain'])).toBe('');
    // This scenario never calls getPreviewUrl or records an evidence-open event.
    const saved = await new RecordsStore(project.repositoryPath, path.join(directory, 'reconstruction')).load();
    expect(saved?.tasks[0].stage).toBe('complete');
    expect(saved?.tasks[0].operation?.appliedCommit).toBe(done.operation?.appliedCommit);
  }, 120000);

  it('preserves dirty user files/index on completion and retries the same accepted operation after the user resolves them', async () => {
    const task = await resultReady();
    const original = await git(project.repositoryPath, ['rev-parse', 'main']);
    const readme = path.join(project.repositoryPath, 'README.md');
    await writeFile(readme, 'User work that Bossbench must not commit or erase.\n');
    await git(project.repositoryPath, ['add', 'README.md']);
    await writeFile(path.join(project.repositoryPath, 'private-draft.txt'), 'Untracked user draft\n');
    const staged = await git(project.repositoryPath, ['diff', '--cached']);
    const blocked = await complete(task);
    expect(blocked.stage).toBe('applying');
    expect(blocked.integration).toBe('failed');
    expect(blocked.execution).toBe('blocked');
    expect(blocked.intervention?.prompt).toMatch(/uncommitted changes/i);
    expect(await readFile(readme, 'utf8')).toContain('must not commit or erase');
    expect(await readFile(path.join(project.repositoryPath, 'private-draft.txt'), 'utf8')).toBe('Untracked user draft\n');
    expect(await git(project.repositoryPath, ['diff', '--cached'])).toBe(staged);
    expect(await git(project.repositoryPath, ['rev-parse', 'main'])).toBe(original);
    expect(blocked.runs.filter(run => run.role === 'integrator')).toHaveLength(0);
    // Simulate the user settling the fixture's local edits; the runtime never does this.
    await git(project.repositoryPath, ['restore', '--source=HEAD', '--staged', '--worktree', '--', 'README.md']);
    await rm(path.join(project.repositoryPath, 'private-draft.txt'));
    await send({ type: 'retryTask', projectId: project.id, taskId: task.id });
    await runtime.waitForIdle();
    const done = await current(task.id);
    expect(done.stage, done.intervention?.prompt).toBe('complete');
    expect(done.operation?.id).toBe(blocked.operation?.id);
    expect(done.acceptedResultId).toBe(task.result!.id);
    expect(await git(project.repositoryPath, ['rev-list', '--count', 'main'])).toBe('2');
  }, 120000);

  it('completes a nonvisual written result without inventing an application-code commit', async () => {
    const original = await git(project.repositoryPath, ['rev-parse', 'main']);
    const task = await create('Prepare a nonvisual written report about this sample project.');
    expect(task.stage, task.intervention?.prompt).toBe('results');
    expect(task.result?.sourceCommit).toBe(original);
    expect(task.result?.baseCommit).toBe(original);
    expect(task.result?.writtenResult).toMatch(/no production authentication/i);
    const done = await complete(task);
    expect(done.stage, done.intervention?.prompt).toBe('complete');
    expect(done.operation?.status).toBe('applied');
    expect(done.operation?.candidateCommit).toBeUndefined();
    expect(await git(project.repositoryPath, ['rev-parse', 'main'])).toBe(original);
    expect(await git(project.repositoryPath, ['rev-list', '--count', 'main'])).toBe('1');
    const saved = await new RecordsStore(project.repositoryPath, path.join(directory, 'report-recovery')).load();
    expect(saved?.tasks[0].result?.writtenResult).toBe(task.result?.writtenResult);
  }, 120000);

  it('reconciles publication before receipt after restart without duplicating the commit or worker', async () => {
    await runtime.shutdown();
    runtime = await start({ afterPublish: async () => { throw new Error('Injected interruption after publication, before receipt'); } });
    const task = await resultReady();
    const interrupted = await complete(task);
    expect(interrupted.stage).not.toBe('complete');
    expect(interrupted.execution).toBe('blocked');
    expect(interrupted.operation?.candidateCommit).toBeTruthy();
    const applied = await git(project.repositoryPath, ['rev-parse', 'main']);
    expect(applied).toBe(interrupted.operation!.candidateCommit);
    expect(await git(project.repositoryPath, ['rev-list', '--count', 'main'])).toBe('2');
    const integrators = interrupted.runs.filter(run => run.role === 'integrator').length;
    await runtime.shutdown();
    runtime = await start();
    await runtime.waitForIdle();
    const recovered = await current(task.id);
    expect(recovered.stage, recovered.intervention?.prompt).toBe('complete');
    expect(recovered.operation?.appliedCommit).toBe(applied);
    expect(recovered.runs.filter(run => run.role === 'integrator')).toHaveLength(integrators);
    expect(await git(project.repositoryPath, ['rev-list', '--count', 'main'])).toBe('2');
    expect(await git(project.repositoryPath, ['rev-parse', 'main'])).toBe(applied);
    const durable = await new RecordsStore(project.repositoryPath, path.join(directory, 'receipt-recovery')).load();
    expect(durable?.tasks[0].operation?.status).toBe('applied');
  }, 120000);

  it('cancels a task awaiting an answer and retains its records across restart', async () => {
    const task = await create('Add newsletter signup with an accent color');
    expect(task.intervention?.kind).toBe('question');
    await send({ type: 'cancelTask', projectId: project.id, taskId: task.id });
    await runtime.waitForIdle();
    await runtime.shutdown(); runtime = await start();
    const cancelled = await current(task.id);
    expect(cancelled.stage).toBe('cancelled');
    expect(cancelled.execution).toBe('idle');
    expect(cancelled.intervention).toBeUndefined();
    expect(cancelled.runs.filter(run => run.role === 'worker')).toHaveLength(0);
    expect(cancelled.description).toBe(task.description);
    await send({ type: 'startTask', projectId: project.id, taskId: task.id });
    await runtime.waitForIdle();
    const restarted = await current(task.id);
    expect(restarted.stage).toBe('planning');
    expect(restarted.intervention?.kind).toBe('question');
    expect(restarted.intervention?.prompt).toBe(task.intervention?.prompt);
    expect(restarted.runs.filter(run => run.role === 'worker')).toHaveLength(0);
    expect(await git(project.repositoryPath, ['rev-list', '--count', 'main'])).toBe('1');
  }, 60000);

  it('reworks a conflicting accepted result after primary advances and preserves the external commit', async () => {
    const prepared = await resultReady();
    await writeFile(path.join(project.repositoryPath, 'external-notes.txt'), 'An external contributor committed this independently.\n');
    const page = path.join(project.repositoryPath, 'index.html');
    await writeFile(page, (await readFile(page, 'utf8')).replace('Good ideas deserve', 'External ideas deserve'));
    await git(project.repositoryPath, ['add', 'external-notes.txt', 'index.html']);
    await git(project.repositoryPath, ['-c', 'user.name=External Contributor', '-c', 'user.email=external@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '-m', 'Add independent external notes']);
    const external = await git(project.repositoryPath, ['rev-parse', 'main']);
    const blocked = await complete(prepared);
    expect(blocked.stage).toBe('applying');
    expect(blocked.execution).toBe('blocked');
    expect(blocked.intervention?.prompt).toMatch(/conflict|patch failed|does not apply|apply failed|fresh result/i);
    expect(await git(project.repositoryPath, ['rev-parse', 'main'])).toBe(external);
    expect(await readFile(path.join(project.repositoryPath, 'index.html'), 'utf8')).not.toContain('bossbench-signup');
    await send({ type: 'requestChanges', projectId: project.id, taskId: prepared.id, feedback: 'Prepare the signup on the current primary branch and preserve the independent external notes.' });
    await runtime.waitForIdle();
    const reworked = await current(prepared.id);
    expect(reworked.stage, reworked.intervention?.prompt).toBe('results');
    expect(reworked.result?.id).not.toBe(prepared.result?.id);
    expect(reworked.result?.baseCommit).toBe(external);
    expect(reworked.acceptedResultId).toBeUndefined();
    expect(reworked.operation).toBeUndefined();
    expect(await git(project.repositoryPath, ['rev-parse', 'main'])).toBe(external);
    const completed = await complete(reworked);
    expect(completed.stage, completed.intervention?.prompt).toBe('complete');
    expect(completed.acceptedResultId).toBe(reworked.result!.id);
    expect(completed.operation?.id).not.toBe(blocked.operation?.id);
    expect(await git(project.repositoryPath, ['merge-base', '--is-ancestor', external, 'main'])).toBe('');
    expect(await git(project.repositoryPath, ['rev-list', '--count', 'main'])).toBe('3');
    expect(await readFile(path.join(project.repositoryPath, 'external-notes.txt'), 'utf8')).toBe('An external contributor committed this independently.\n');
    expect(await readFile(path.join(project.repositoryPath, 'index.html'), 'utf8')).toContain('bossbench-signup');
  }, 120000);

  it('starts a backlog task at the latest main commit while another branch has local changes', async () => {
    const backlog = await create('Prepare a nonvisual written report about this sample project.', false);
    await git(project.repositoryPath, ['branch', 'local-work']);
    await git(project.repositoryPath, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-m', 'Advance main']);
    const original = await git(project.repositoryPath, ['rev-parse', 'main']);
    await git(project.repositoryPath, ['switch', 'local-work']);
    await writeFile(path.join(project.repositoryPath, 'README.md'), 'A staged user draft unrelated to the written report.\n');
    await git(project.repositoryPath, ['add', 'README.md']);
    await writeFile(path.join(project.repositoryPath, 'local-notes.txt'), 'Untracked user notes\n');
    const staged = await git(project.repositoryPath, ['diff', '--cached']);
    await send({ type: 'startTask', projectId: project.id, taskId: backlog.id });
    await runtime.waitForIdle();
    const prepared = await current(backlog.id);
    expect(prepared.stage, prepared.intervention?.prompt).toBe('results');
    expect(prepared.answers).toEqual([]);
    expect(prepared.result?.baseCommit).toBe(original);
    expect(await git(project.repositoryPath, ['branch', '--show-current'])).toBe('local-work');
    const completed = await complete(prepared);
    expect(completed.stage, completed.intervention?.prompt).toBe('complete');
    expect(completed.operation?.status).toBe('applied');
    expect(completed.operation?.candidateCommit).toBeUndefined();
    expect(completed.runs.filter(run => run.role === 'integrator')).toHaveLength(0);
    expect(await git(project.repositoryPath, ['rev-parse', 'main'])).toBe(original);
    expect(await git(project.repositoryPath, ['diff', '--cached'])).toBe(staged);
    expect(await readFile(path.join(project.repositoryPath, 'README.md'), 'utf8')).toBe('A staged user draft unrelated to the written report.\n');
    expect(await readFile(path.join(project.repositoryPath, 'local-notes.txt'), 'utf8')).toBe('Untracked user notes\n');
    const saved = await new RecordsStore(project.repositoryPath, path.join(directory, 'dirty-report-recovery')).load();
    expect(saved?.tasks[0].stage).toBe('complete');
    expect(saved?.tasks[0].result?.writtenResult).toBe(prepared.result?.writtenResult);
  }, 120000);

  it('records active cancellation as interrupted only after the provider acknowledges stopping', async () => {
    let workerStarted!: () => void;
    const started = new Promise<void>(resolve => { workerStarted = resolve; });
    let stopRequested!: () => void;
    const stopping = new Promise<void>(resolve => { stopRequested = resolve; });
    let acknowledgeStop!: () => void;
    const acknowledged = new Promise<void>(resolve => { acknowledgeStop = resolve; });
    const delegate = new FakeAdapter();
    const controlled: AgentAdapter = {
      id: 'fake', detect: () => delegate.detect(),
      async run(request) {
        if (request.role !== 'worker') return delegate.run(request);
        workerStarted();
        await new Promise<never>((_resolve, reject) => {
          const onAbort = () => {
            stopRequested();
            void acknowledged.then(() => { request.signal?.removeEventListener('abort', onAbort); reject(new Error('Sample provider acknowledged interruption.')); });
          };
          if (request.signal?.aborted) onAbort();
          else request.signal?.addEventListener('abort', onAbort, { once: true });
        });
        throw new Error('An interrupted worker must never continue to mutate files.');
      },
    };
    await runtime.shutdown();
    runtime = await start({ adapters: [controlled] });
    try {
      const snapshot = await send({ type: 'createTask', projectId: project.id, description: 'Add newsletter signup with a blue accent.', start: true });
      const taskId = snapshot.projects[0].tasks[0].id;
      await started;
      const running = await current(taskId);
      expect(running.runs.filter(run => run.role === 'worker' && run.status === 'running')).toHaveLength(1);
      await send({ type: 'cancelTask', projectId: project.id, taskId });
      await stopping;
      const pending = await current(taskId);
      expect(pending.stage).toBe('cancelled');
      expect(pending.execution).toBe('running');
      expect(pending.runs.find(run => run.role === 'worker')?.status).toBe('running');
      acknowledgeStop();
      await runtime.waitForIdle();
      const stopped = await current(taskId);
      expect(stopped.stage).toBe('cancelled');
      expect(stopped.execution).toBe('idle');
      const worker = stopped.runs.filter(run => run.role === 'worker');
      expect(worker).toHaveLength(1);
      expect(worker[0].status).toBe('interrupted');
      expect(worker[0].finishedAt).toBeTruthy();
      expect(stopped.runs.some(run => run.status === 'running')).toBe(false);
      expect(stopped.runs.filter(run => run.role === 'reviewer' || run.role === 'integrator')).toHaveLength(0);
      expect(await git(project.repositoryPath, ['rev-list', '--count', 'main'])).toBe('1');
      await runtime.shutdown(); runtime = await start();
      expect((await current(taskId)).runs).toEqual(stopped.runs);
      expect((await current(taskId)).execution).toBe('idle');
    } finally { acknowledgeStop(); }
  }, 60000);
});
