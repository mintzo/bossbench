import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Task, TaskActivity } from '../../contracts/src/index';
import { ActivityContents, TaskActivityPanel, activityStatus } from './components/TaskActivity';

const task = { id: 'task', stage: 'execution', execution: 'running' } as Task;
const activity: TaskActivity = { lastEventAt: new Date(Date.now() - 60_000).toISOString(), entries: [{ id: 'tool', source: 'agent', status: 'running', label: 'Running command', detail: 'npm test', startedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }] };
describe('optional live activity', () => {
  it('renders only the disclosure until explicitly opened', () => {
    const html = renderToStaticMarkup(React.createElement(TaskActivityPanel, { task, activity }));
    expect(html).toContain('View activity');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toMatch(/npm test|Last update|activity-content/);
  });
  it('shows current actions and honest silence without declaring a stalled run', () => {
    const html = renderToStaticMarkup(React.createElement(ActivityContents, { task, activity }));
    expect(html).toContain('npm test');
    expect(html).toContain('No recent activity reported');
    expect(html).toContain('Viewing adds no AI tokens');
  });
  it('does not show stale running tools after cancellation, recovery, or waiting', () => {
    for (const patch of [{ stage: 'cancelled' }, { execution: 'blocked' }, { execution: 'waiting', waitingReason: 'Waiting for prerequisite' }]) {
      const stopped = { ...task, ...patch } as Task;
      expect(activityStatus(stopped).running).toBe(false);
      const html = renderToStaticMarkup(React.createElement(ActivityContents, { task: stopped, activity }));
      expect(html).not.toContain('npm test');
    }
  });
});
