import { describe, expect, it } from 'vitest';
import type { Task } from '../../contracts/src/index';
import { canComplete, canDragTask, canEditTaskScheduling, canMoveToBacklog, canStartTask, columnDropAction, columnFor, isTicketComplete, isWaiting, latestUpdate, parseResourceKeys, taskStatus } from './model';

const ready = { stage: 'results', execution: 'idle', evidence: 'ready', integration: 'none', result: { id: 'result-1' } } as Task;
describe('result acceptance controls', () => {
  it('restarts cancelled tasks by button or drag only after shutdown and recovery settle', () => {
    const cancelled = { ...ready, stage: 'cancelled' as const };
    expect(columnFor(cancelled)).toBe('backlog');
    expect(canStartTask(cancelled)).toBe(true);
    expect(canDragTask(cancelled)).toBe(true);
    expect(columnDropAction(cancelled, 'progress')).toBe('startTask');
    for (const patch of [
      { execution: 'running' }, { execution: 'blocked' }, { archiveState: 'archiving' },
      { integration: 'failed' }, { stage: 'complete' }, { stage: 'results' },
    ] as Partial<Task>[]) {
      expect(canStartTask({ ...cancelled, ...patch })).toBe(false);
      expect(columnDropAction({ ...cancelled, ...patch }, 'progress')).toBeUndefined();
    }
  });
  it('separates tasks needing a decision or recovery from active work and ready results', () => {
    for (const execution of ['blocked', 'failed', 'interrupted'] as const) {
      expect(columnFor({...ready, stage:'validation', execution})).toBe('attention');
      expect(columnFor({...ready, execution})).toBe('attention');
    }
    for (const kind of ['question', 'permission', 'recovery'] as const) {
      const task = {...ready, stage:'execution', execution:'waiting', intervention:{kind}} as Task;
      expect(columnFor(task)).toBe('attention');
    }
    expect(columnFor({...ready, stage:'applying', integration:'failed'})).toBe('attention');
    expect(columnFor({...ready, stage:'execution', execution:'running'})).toBe('progress');
    expect(columnFor({...ready, stage:'ready', execution:'queued'})).toBe('progress');
    expect(columnFor(ready)).toBe('results');
    expect(columnFor({...ready, stage:'complete'})).toBe('complete');
    expect(columnFor({...ready, stage:'backlog'})).toBe('backlog');
  });
  it('makes a blocked delegated ticket visible through its parent and clears it after recovery', () => {
    const parent = {...ready, id:'parent', stage:'execution', execution:'waiting', childTaskIds:['child']} as Task;
    const child = {...ready, id:'child', parentTaskId:'parent', stage:'validation', execution:'blocked'} as Task;
    expect(columnFor(parent, [parent, child])).toBe('attention');
    expect(columnFor(parent, [parent, {...child, execution:'running'}])).toBe('progress');
    expect(columnFor({...parent, childTaskIds:[]}, [child])).toBe('progress');
  });
  it('offers backlog only for unfinished execution, never accepted integrations or finished results', () => {
    for (const stage of ['planning', 'ready', 'execution', 'validation'] as const) {
      expect(canMoveToBacklog({ ...ready, stage })).toBe(true);
    }
    for (const stage of ['backlog', 'results', 'applying', 'complete', 'cancelled'] as const) {
      expect(canMoveToBacklog({ ...ready, stage })).toBe(false);
    }
    expect(canMoveToBacklog({ ...ready, stage: 'execution', archiveState: 'archiving' })).toBe(false);
    expect(canMoveToBacklog({ ...ready, stage: 'planning', operation: { id: 'accepted' } as Task['operation'] })).toBe(false);
  });
  it('allows direct completion of a stable result without any inspection record', () => {
    expect(canComplete(ready)).toBe(true);
  });
  it('counts verified delegated work as finished without offering individual acceptance', () => {
    const ticket = { ...ready, parentTaskId: 'parent' };
    expect(isTicketComplete(ticket)).toBe(true);
    expect(taskStatus(ticket)).toBe('Ticket complete');
    expect(canComplete(ticket)).toBe(false);
    expect(columnDropAction(ticket, 'complete')).toBeUndefined();
    expect(canDragTask(ticket)).toBe(false);
    expect(isTicketComplete({ ...ticket, stage: 'complete', integration: 'applied' })).toBe(true);
    expect(isTicketComplete(ready)).toBe(false);
    expect(taskStatus(ready)).toBe('Results ready');
  });
  it('does not count revised, unfinished, or blocked tickets as complete', () => {
    const ticket = { ...ready, parentTaskId: 'parent' };
    const changes: Partial<Task>[] = [
      { evidence: 'superseded' }, { evidence: 'preparing' }, { result: undefined },
      { stage: 'validation' }, { stage: 'cancelled' }, { stage: 'backlog' },
      { stage: 'applying', integration: 'applying' }, { integration: 'failed' },
      ...(['running', 'queued', 'waiting', 'blocked', 'failed', 'interrupted'] as const).map(execution => ({ execution })),
      ...(['question', 'permission', 'recovery'] as const).map(kind => ({ intervention: { id: 'q', kind, prompt: 'Input needed', choices: [], createdAt: '' } })),
    ];
    for (const change of changes) {
      expect(isTicketComplete({ ...ticket, ...change }), JSON.stringify(change)).toBe(false);
      expect(taskStatus({ ...ticket, ...change })).not.toBe('Ticket complete');
    }
  });
  it('does not offer completion for moving or superseded results', () => {
    expect(canComplete({ ...ready, execution: 'running' })).toBe(false);
    expect(canComplete({ ...ready, evidence: 'superseded' })).toBe(false);
    expect(canComplete({ ...ready, result: undefined })).toBe(false);
    for(const execution of ['blocked','failed','interrupted'] as const)expect(canComplete({...ready,execution})).toBe(false);
  });
  it('keeps applying work out of the Complete column', () => {
    const applying = { ...ready, stage: 'applying' as const, integration: 'applying' as const };
    expect(columnFor(applying)).toBe('progress');
    expect(canComplete(applying)).toBe(false);
  });
});

describe('dependency and queue presentation', () => {
  const parent = { ...ready, id: 'parent', stage: 'ready', execution: 'waiting', childTaskIds: ['child'] } as Task;
  const child = { ...ready, id: 'child', parentTaskId: parent.id, stage: 'execution', execution: 'running' } as Task;
  it('shows a waiting or queued parent as working while a delegated ticket runs', () => {
    for (const execution of ['waiting', 'queued'] as const) {
      const task = { ...parent, execution };
      for (const stage of ['execution', 'validation'] as const) {
        const tasks = [task, { ...child, stage }];
        expect(taskStatus(task, tasks)).toBe('Working');
        expect(isWaiting(task, tasks)).toBe(false);
        expect(task.execution).toBe(execution);
      }
    }
  });
  it('keeps actual waits visible and returns to waiting when no ticket is running', () => {
    for (const execution of ['queued', 'waiting', 'idle', 'blocked', 'failed', 'interrupted'] as const) {
      const tasks = [parent, { ...child, execution }];
      expect(taskStatus(parent, tasks)).toBe('Waiting');
      expect(isWaiting(parent, tasks)).toBe(true);
    }
    expect(taskStatus(parent, [{ ...child, id: 'unrelated' }])).toBe('Waiting');
    expect(taskStatus({ ...parent, childTaskIds: [] }, [child])).toBe('Waiting');
    expect(taskStatus(parent)).toBe('Waiting');
    for (const stage of ['backlog', 'results', 'complete', 'cancelled'] as const) {
      expect(taskStatus(parent, [{ ...child, stage }])).toBe('Waiting');
    }
  });
  it('preserves parent attention, finished states, and its own active phase', () => {
    const question: NonNullable<Task['intervention']> = { id: 'q', kind: 'question', prompt: 'Choose a color', choices: [], createdAt: '' };
    expect(taskStatus({ ...parent, intervention: question }, [child])).toBe('Needs your answer');
    expect(taskStatus({ ...parent, intervention: { ...question, kind: 'permission' } }, [child])).toBe('Permission needed');
    expect(taskStatus({ ...parent, execution: 'blocked' }, [child])).toBe('Needs attention');
    for (const [stage, label] of [['backlog', 'Backlog'], ['results', 'Results ready'], ['complete', 'Complete'], ['cancelled', 'Cancelled']] as const) {
      expect(taskStatus({ ...parent, stage, execution: 'idle' }, [child])).toBe(label);
    }
    expect(taskStatus({ ...parent, stage: 'validation', execution: 'running' }, [child])).toBe('Checking');
  });
  it('shows automatic repair progress while preserving recovery and checking status',()=>{
    const repairing={...ready,stage:'execution',execution:'running',repair:{automatic:true}} as Task;
    expect(taskStatus(repairing)).toBe('Fixing checks');
    expect(taskStatus({...repairing,repair:{...repairing.repair!,setup:{refreshNpmLockfile:true}}})).toBe('Fixing project setup');
    expect(taskStatus({...repairing,stage:'validation'})).toBe('Checking');
    expect(taskStatus({...repairing,execution:'blocked'})).toBe('Needs attention');
  });
  it('distinguishes dependency waits, queue waits, and user questions', () => {
    expect(taskStatus({ ...ready, stage: 'execution', execution: 'waiting' })).toBe('Waiting');
    expect(taskStatus({ ...ready, stage: 'applying', execution: 'queued' })).toBe('Queued');
    expect(taskStatus({ ...ready, execution: 'waiting', intervention: { id: 'q', kind: 'question', prompt: 'Choose a color', choices: [], createdAt: '' } })).toBe('Needs your answer');
  });
  it('allows timing changes only before the first run starts', () => {
    const waiting = { ...ready, stage: 'ready' as const, execution: 'waiting' as const, runs: [] };
    expect(canEditTaskScheduling(waiting)).toBe(true);
    expect(canEditTaskScheduling({ ...waiting, runs: [{ id: 'started-run' }] as Task['runs'] })).toBe(false);
    expect(canEditTaskScheduling({ ...waiting, execution: 'running' })).toBe(false);
  });
  it('presents the actual wait reason before an older progress update', () => {
    expect(latestUpdate({ ...ready, waitingReason: 'Waiting for the design task to complete', history: [{ id: 'h', at: '', message: 'Worker started' }] })).toBe('Waiting for the design task to complete');
    expect(parseResourceKeys('shared-db, shared-db, test-account\npreview-data')).toEqual(['shared-db', 'test-account', 'preview-data']);
  });
});
