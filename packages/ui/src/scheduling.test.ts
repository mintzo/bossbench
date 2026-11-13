import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Task } from '../../contracts/src/index';
import { TaskSchedulingFields } from './scheduling';

describe('editing prerequisite choices', () => {
  it('keeps a selected cancelled prerequisite available to remove', () => {
    const tasks = [{ id: 'cancelled-task', title: 'Cancelled outcome', stage: 'cancelled', execution: 'idle' }] as Task[];
    const render = (dependsOn: string[]) => renderToStaticMarkup(createElement(TaskSchedulingFields, {
      tasks, dependsOn, resources: '', onDependencies: () => undefined, onResources: () => undefined,
    }));
    expect(render(['cancelled-task'])).toContain('Cancelled outcome');
    expect(render(['cancelled-task'])).toContain('checked=""');
    expect(render([])).not.toContain('Cancelled outcome');
  });
});
