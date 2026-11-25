import { describe, expect, it } from 'vitest';
import type { ActivityEntry, ProjectView, Task } from '../../contracts/src/index';
import { projectFeed } from './operations';

const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString();
const task: Task = {
  id: 'task', ticketId: 'task', title: 'Verify changes', description: 'Run the configured checks.', revision: 1,
  createdAt: at(0), updatedAt: at(10), configuration: { provider: 'fake' }, stage: 'validation', execution: 'running',
  evidence: 'preparing', decision: 'none', attention: 'none', integration: 'none', answers: [], runs: [], history: [],
};
const check = (id: string, seconds: number, status: ActivityEntry['status']): ActivityEntry => ({
  id, label: 'Running project command', detail: 'npm test', kind: 'check', source: 'runtime', status, startedAt: at(seconds - 1), updatedAt: at(seconds),
});
const project = (tasks: Task[], taskActivity: ProjectView['taskActivity'] = {}): ProjectView => ({
  schemaVersion: 2, id: 'project', name: 'Project', primaryBranch: 'main', defaults: { provider: 'fake' },
  recipe: { check: [] }, tasks, taskActivity, revision: 1, commandIds: [], createdAt: at(0), repositoryPath: '/sample', dirty: false,
});

describe('project event stream', () => {
  it('classifies the current check, prior failure, and recorded decision separately', () => {
    const waiting: Task = {
      ...task, id: 'waiting', execution: 'waiting', attention: 'question',
      intervention: { id: 'question', kind: 'question', prompt: 'Continue?', choices: ['Continue'], createdAt: at(3) },
    };
    const activity = { entries: [check('stale', 2, 'running'), check('failure', 4, 'failed'), check('check', 5, 'running')] };
    const events = projectFeed([project([task, waiting], { task: activity, waiting: { entries: [check('paused', 6, 'running')] } })]);
    expect(events.map(({ id, category }) => [id, category])).toEqual([
      ['check', 'active'], ['failure', 'errors'], ['question', 'decisions'],
    ]);
  });

  it('records an answer without its contents and emits a resume only when work actually begins', () => {
    const history = [{ id: 'answer', at: at(2), message: 'You: My private answer' }];
    const transitions: NonNullable<Task['timing']>['transitions'] = [
      { at: at(1), state: 'blocked', stage: 'planning' }, { at: at(2), state: 'waiting', stage: 'planning' },
    ];
    const queued: Task = { ...task, execution: 'queued', history, timing: { commands: [], transitions } };
    expect(projectFeed([project([queued])]).map(({ label, detail }) => [label, detail])).toEqual([['Answer received', undefined]]);
    const resumed: Task = {
      ...queued, stage: 'planning', execution: 'running',
      timing: { commands: [], transitions: [...transitions, { at: at(3), state: 'working', stage: 'planning' }] },
    };
    expect(projectFeed([project([resumed])]).map(({ label, at: time, category }) => [label, time, category])).toEqual([
      ['Planning the task', at(3), 'active'], ['Work resumed', at(3), 'activity'], ['Answer received', at(2), 'decisions'],
    ]);
  });
});
