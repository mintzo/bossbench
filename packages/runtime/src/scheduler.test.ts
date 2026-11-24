import { describe, expect, it } from 'vitest';
import { FairScheduler, type ScheduledJob, validateDependencyChange } from './scheduler.js';

const job = (key: string, projectId = 'a', extra: Partial<ScheduledJob> = {}): ScheduledJob => ({ key, taskId: key, projectId, provider: 'fake', integration: false, repository: `/repo/${projectId}`, resources: [], ...extra });
describe('fair bounded admission', () => {
  it('bounds global, project and provider slots while making progress in another project/provider', () => {
    const queue = new FairScheduler(); queue.configure({ globalLimit: 3, providerLimits: { fake: 1 } }); queue.setProjectLimit('b', 1);
    queue.enqueue(job('a1')); queue.enqueue(job('a2')); queue.enqueue(job('b1', 'b', { provider: 'codex' })); queue.enqueue(job('b2', 'b', { provider: 'codex' })); queue.enqueue(job('c1', 'c', { provider: 'codex' }));
    expect(queue.take()?.key).toBe('a1'); expect(queue.take()?.key).toBe('b1'); expect(queue.take()?.key).toBe('c1'); expect(queue.take()).toBeUndefined();
    queue.finish('a1'); expect(queue.take()?.key).toBe('a2'); expect(queue.status().activeJobs).toBe(3);
  });
  it('round-robins projects and skips blocked dependencies without allocating their slot', () => {
    const queue = new FairScheduler(); queue.configure({ globalLimit: 1, providerLimits: {} });
    queue.enqueue(job('a1')); queue.enqueue(job('a2')); queue.enqueue(job('b1', 'b')); queue.enqueue(job('b2', 'b'));
    const blockers = new Map([['a1', 'Waiting for dependency.']]);
    expect(queue.take(blockers)?.key).toBe('a2'); queue.finish('a2'); expect(queue.take(blockers)?.key).toBe('b1'); queue.finish('b1');
    expect(queue.take(blockers)?.key).toBe('b2'); queue.finish('b2'); expect(queue.take(blockers)).toBeUndefined(); expect(queue.status().activeJobs).toBe(0);
    blockers.clear(); expect(queue.take(blockers)?.key).toBe('a1');
  });
  it('does not consume a worker slot for a queued integration or a shared resource wait', () => {
    const queue = new FairScheduler(); queue.setProjectLimit('a', 4);
    queue.enqueue(job('integration1', 'a', { integration: true })); queue.enqueue(job('integration2', 'a', { integration: true }));
    queue.enqueue(job('database1', 'b', { resources: ['shared-database'] })); queue.enqueue(job('database2', 'c', { resources: ['shared-database'] })); queue.enqueue(job('unrelated', 'd'));
    expect(queue.take()?.key).toBe('integration1'); expect(queue.take()?.key).toBe('database1'); expect(queue.take()?.key).toBe('unrelated'); expect(queue.take()).toBeUndefined();
    expect(queue.status()).toMatchObject({ activeJobs: 3, queuedJobs: 2 });
    queue.finish('integration1'); expect(queue.take()?.key).toBe('integration2'); queue.finish('database1'); expect(queue.take()?.key).toBe('database2');
  });
  it('applies lowered limits only to future dispatch and keeps active ownership until finish', () => {
    const queue = new FairScheduler(); queue.enqueue(job('a1')); queue.enqueue(job('a2')); queue.enqueue(job('b1', 'b'));
    queue.take(); queue.take(); queue.configure({ globalLimit: 1, providerLimits: {} });
    expect(queue.status().activeJobs).toBe(2); expect(queue.take()).toBeUndefined(); queue.finish('a1'); expect(queue.take()).toBeUndefined(); queue.finish('b1'); expect(queue.take()?.key).toBe('a2');
  });
  it('can queue completion behind the same task without overlapping its finishing execution', () => {
    const queue = new FairScheduler(); queue.enqueue(job('a1')); queue.take(); queue.enqueue(job('a1', 'a', { integration: true }));
    expect(queue.take()).toBeUndefined(); queue.finish('a1'); expect(queue.take()).toMatchObject({ key: 'a1', integration: true });
  });
  it('retains shared resources owned by an unreconciled previous process', () => {
    const queue = new FairScheduler(); queue.hold(job('unknown', 'a', { resources: ['database'] }));
    queue.enqueue(job('waiter', 'b', { resources: ['database'] })); queue.enqueue(job('independent', 'c'));
    expect(queue.take()?.key).toBe('independent'); expect(queue.take()).toBeUndefined();
    queue.finish('unknown'); expect(queue.take()?.key).toBe('waiter');
  });
  it('hands off provider slots in both directions while keeping shared resources locked', async () => {
    const queue = new FairScheduler();
    queue.configure({ globalLimit: 3, providerLimits: { fake: 1, codex: 1 } });
    queue.setProjectLimit('a', 3);
    queue.enqueue(job('planning', 'a', { resources: ['database'] }));
    queue.enqueue(job('coding', 'a', { provider: 'codex' }));
    expect(queue.take()?.key).toBe('planning');
    expect(queue.take()?.key).toBe('coding');

    const signal = new AbortController().signal;
    const waiting = queue.waitForProvider('planning', 'codex', signal);
    expect(waiting).toBeInstanceOf(Promise);
    expect(queue.waitForProvider('coding', 'fake', signal)).toBeUndefined();
    await waiting;

    queue.enqueue(job('other', 'a', { provider: 'claude', resources: ['database'] }));
    expect(queue.take()).toBeUndefined();
    queue.finish('planning');
    expect(queue.take()?.key).toBe('other');
  });
  it('cancels a provider wait and keeps the other job’s slot intact', async () => {
    const queue = new FairScheduler();
    queue.configure({ globalLimit: 4, providerLimits: { codex: 1 } });
    queue.enqueue(job('first'));
    queue.enqueue(job('second', 'b', { provider: 'codex' }));
    queue.take();
    queue.take();
    const controller = new AbortController();
    const waiting = queue.waitForProvider('first', 'codex', controller.signal);
    controller.abort(new Error('Stopped'));
    await expect(waiting).rejects.toThrow('Stopped');
    queue.finish('first');
    queue.enqueue(job('third', 'b', { provider: 'codex' }));
    expect(queue.take()).toBeUndefined();
    queue.finish('second');
    expect(queue.take()?.key).toBe('third');
  });
});
describe('dependency graph validation', () => {
  const tasks = [{ id: 'a', dependsOn: [] }, { id: 'b', dependsOn: ['a'] }, { id: 'c', dependsOn: ['b'] }];
  it('rejects missing, self, duplicate and cyclic edges before changing the supplied graph', () => {
    const original = structuredClone(tasks);
    expect(() => validateDependencyChange(tasks, 'a', ['foreign'])).toThrow(/this project/);
    expect(() => validateDependencyChange(tasks, 'a', ['a'])).toThrow(/itself/);
    expect(() => validateDependencyChange(tasks, 'a', ['c'])).toThrow(/cycle/);
    expect(() => validateDependencyChange(tasks, 'c', ['a', 'a'])).toThrow(/unique/);
    expect(tasks).toEqual(original);
    expect(() => validateDependencyChange(tasks, 'c', ['a'])).not.toThrow();
  });
});
