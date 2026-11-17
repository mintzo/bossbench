import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Task, TaskActivity } from '../../contracts/src/index';
import { ActivityContents, TaskActivityPanel, activityStatus } from './components/TaskActivity';

const task = { id: 'task', stage: 'execution', execution: 'running' } as Task;
const activity: TaskActivity = { lastEventAt: new Date(Date.now() - 60_000).toISOString(), entries: [{ id: 'tool', source: 'agent', status: 'running', label: 'Running command', detail: 'npm test', startedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }] };
describe('task live activity', () => {
  it('renders live events and the raw logs control only on the Activity tab', () => {
    expect(renderToStaticMarkup(React.createElement(TaskActivityPanel, { task, activity, active: false }))).toBe('');
    const html = renderToStaticMarkup(React.createElement(TaskActivityPanel, { task, activity, active: true }));
    expect(html).toContain('Raw logs');
    expect(html).toContain('npm test');
  });
  it('shows current actions and honest silence without declaring a stalled run', () => {
    const html = renderToStaticMarkup(React.createElement(ActivityContents, { task, activity }));
    expect(html).toContain('npm test');
    expect(html).toContain('No recent activity reported');
    expect(html).toContain('Viewing adds no AI tokens');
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
