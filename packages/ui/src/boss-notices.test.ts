import { describe, expect, it } from 'vitest';
import type { ProjectView, Task } from '../../contracts/src/index';
import { bossNotices } from './boss-notices';

const at = '2026-01-01T00:00:00Z';
function task(id: string, fields: Partial<Task> = {}): Task {
  return { id, ticketId: id, title: id, description: id, stage: 'execution', execution: 'running',
    revision: 1, createdAt: at, updatedAt: at, evidence: 'pending', decision: 'none', attention: 'none', integration: 'none',
    configuration: { provider: 'fake' }, runs: [], history: [], answers: [], ...fields };
}
function notices(...tasks: Task[]) {
  const project: ProjectView = { schemaVersion: 2, id: 'project', name: 'Project', primaryBranch: 'main', revision: 0,
    defaults: { provider: 'fake' }, recipe: { check: [] }, tasks, commandIds: [], createdAt: at, repositoryPath: '/sample', dirty: false };
  return bossNotices(project);
}

describe('Boss notifications', () => {
  it('keeps a single decision notice while downstream work waits and retires it after resolution', () => {
    const question = task('Extraction', { execution: 'blocked', intervention: { kind: 'question', id: 'strategy', prompt: 'Which format?', choices: [], createdAt: at } });
    const dependent = task('Validation', { execution: 'waiting', dependsOn: [question.id] });
    const [notice] = notices(question, dependent);
    expect(notice).toMatchObject({ id: 'strategy', taskId: 'Extraction', interventionId: 'strategy' });
    expect(notice.detail).toContain('Holding up Validation');
    expect(notices({ ...question, revision: 2 }, dependent)).toEqual([notice]);
    expect(notices({ ...question, execution: 'running', intervention: undefined }, dependent)).toEqual([]);
  });

  it('groups matching active briefs and excludes a delegated parent and its own child', () => {
    const first = task('one', { description: 'Review specs' }), second = task('two', { description: 'Review  specs' });
    const [overlap] = notices(second, first);
    expect(overlap).toMatchObject({ taskId: 'one', compareWith: ['two'] });
    expect(notices(first, second)).toEqual([overlap]);
    expect(notices(first, { ...second, parentTaskId: first.id })).toEqual([]);
    expect(notices(first, { ...second, stage: 'backlog' })).toEqual([]);
  });

  it('publishes the milestone only when all open outcomes have finished', () => {
    const done = task('documentation', { stage: 'complete', execution: 'idle' });
    expect(notices(done)).toHaveLength(1);
    expect(notices(done, task('build'))).toEqual([]);
    expect(notices()).toEqual([]);
  });
});
