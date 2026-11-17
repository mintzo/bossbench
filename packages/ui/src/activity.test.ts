import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { HistoryEntry, RunRecord, Task, TaskActivity } from '../../contracts/src/index';
import { ActivityContents, TaskActivityPanel, activityStatus } from './components/TaskActivity';
import { groupTaskEvents, implementationRetries, taskTimeline } from './task-timeline';

const task = { id: 'task', stage: 'execution', execution: 'running', runs: [], history: [] } as unknown as Task;
const activity: TaskActivity = { lastEventAt: new Date(Date.now() - 60_000).toISOString(), entries: [{ id: 'tool', source: 'agent', status: 'running', label: 'Running command', detail: 'npm test', startedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }] };
describe('task live activity', () => {
  it('renders live events and the raw logs control only on the Activity tab', () => {
    expect(renderToStaticMarkup(React.createElement(TaskActivityPanel, { task, activity, active: false }))).toBe('');
    const html = renderToStaticMarkup(React.createElement(TaskActivityPanel, { task, activity, active: true }));
    expect(html).toContain('aria-pressed="true">Highlights');
    expect(html).toContain('All events');
    expect(html).toContain('Raw logs');
    expect(html).toContain('npm test');
  });
  it('shows current actions and honest silence without declaring a stalled run', () => {
    const html = renderToStaticMarkup(React.createElement(ActivityContents, { task, activity }));
    expect(html).toContain('npm test');
    expect(html).toContain('No recent activity reported');
  });
  it('flags a missed heartbeat independently of the last activity event', () => {
    const heartbeatAt = new Date(Date.now() - 40_000).toISOString();
    const html = renderToStaticMarkup(React.createElement(ActivityContents, {
      task, activity: { ...activity, heartbeatAt, lastEventAt: new Date().toISOString() },
    }));
    expect(html).toContain('Possibly stalled');
    expect(html).toContain('missed its worker heartbeat');
  });
  it('does not show stale running tools after cancellation, recovery, or waiting', () => {
    for (const patch of [{ stage: 'cancelled' }, { execution: 'blocked' }, { execution: 'waiting', waitingReason: 'Waiting for prerequisite' }]) {
      const stopped = { ...task, ...patch } as Task;
      expect(activityStatus(stopped).running).toBe(false);
      const html = renderToStaticMarkup(React.createElement(ActivityContents, { task: stopped, activity }));
      expect(html).not.toContain('npm test');
    }
  });
  it('shows delegated work without reviving the parent’s stale running tools', () => {
    const parent = { ...task, id: 'parent', stage: 'ready', execution: 'waiting', childTaskIds: [task.id], waitingReason: 'Waiting for delegated ticket' } as Task;
    const html = renderToStaticMarkup(React.createElement(ActivityContents, { task: parent, tasks: [parent, task], activity }));
    expect(html).toContain('<strong>Working</strong>');
    expect(html).toContain('status-dot blue');
    expect(html).toContain('Open a ticket to see its live activity');
    expect(html).not.toMatch(/npm test|No recent activity reported|Waiting for delegated ticket/);
  });
});

describe('task history', () => {
  const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString();
  const event = (seconds: number, message: string): HistoryEntry => ({ id: `event-${seconds}`, at: at(seconds), message });
  const run = (seconds: number, status: RunRecord['status'], provider: RunRecord['configuration']['provider'] = 'codex'): RunRecord => ({
    id: `run-${seconds}`, role: 'worker', status, startedAt: at(seconds), finishedAt: at(seconds + 3), configuration: { provider },
  });

  it('groups chronologically, retains every history message, and collapses genuine retries', () => {
    const history = [
      event(2, 'worker started.'),
      event(6, 'Resuming implementation with the saved plan.'),
      event(9, 'worker started.'),
      event(15, 'Changes requested: the modal needs a close button'),
      event(21, 'worker started.'),
    ];
    const events = taskTimeline({ ...task, history, runs: [run(1, 'failed'), run(8, 'complete'), run(20, 'complete')] });
    const runs = groupTaskEvents(events);
    expect(runs.flatMap(group => group.events.flatMap(item => item.history ?? []))).toEqual(history);
    expect(runs.find(group => group.run?.id === 'run-8')?.events.some(item => item.history?.id === 'event-9')).toBe(true);
    const retries = implementationRetries(events);
    expect(retries.map(retry => retry.count)).toEqual([2]);
    expect(retries[0]?.events.flatMap(item => item.history?.id ?? [])).toEqual(['event-2', 'event-6', 'event-9']);
  });

  it('marks a catalog timeout recovered only after a Codex run resolves its configuration', () => {
    const history = [event(0, 'Codex model/list timed out. Check the provider connection and retry.')];
    expect(taskTimeline({ ...task, history, runs: [run(5, 'complete', 'claude')] })[0]?.status).toBe('Failed');
    expect(taskTimeline({ ...task, history, runs: [run(5, 'complete')] })[0]?.status).toBe('Recovered');
  });

  it('preserves explicit run ownership and leaves mismatched session roles unassigned', () => {
    const runs: RunRecord[] = [run(1, 'complete'), { ...run(2, 'complete'), role: 'reviewer' }];
    const entry = { ...activity.entries[0]!, role: 'worker' as const, updatedAt: at(3) };
    const groups = groupTaskEvents(taskTimeline({ ...task, runs }, { entries: [entry] }));
    expect(groups.find(group => group.events.some(item => item.id === 'end-run-1'))?.run?.id).toBe('run-1');
    expect(groups.find(group => group.events.some(item => item.session === entry))?.run).toBeUndefined();
    expect(groups.flatMap(group => group.events.map(item => item.at))).toEqual([at(1), at(2), at(3), at(4), at(5)]);
  });

  it('summarizes structured errors in milestones and discloses the original message', () => {
    const history = [event(0, 'Error: {"message":"Cannot prepare the preview","code":"E_PREVIEW"}')];
    const html = renderToStaticMarkup(React.createElement(TaskActivityPanel, { task: { ...task, history }, active: true }));
    expect(html).toContain('<strong>Cannot prepare the preview</strong>');
    expect(html).toContain('<summary>View payload</summary><pre>Error: {&quot;message&quot;:');
    expect(html).toContain('E_PREVIEW');
  });
});
