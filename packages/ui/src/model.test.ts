import { describe, expect, it } from 'vitest';
import type { Task } from '../../contracts/src/index';
import { canComplete, canEditTaskScheduling, canMoveToBacklog, columnFor, latestUpdate, parseResourceKeys, taskStatus } from './model';

const ready = { stage: 'results', execution: 'idle', evidence: 'ready', integration: 'none', result: { id: 'result-1' } } as Task;
describe('result acceptance controls', () => {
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
  it('shows automatic repair progress while preserving recovery and checking status',()=>{
    const repairing={...ready,stage:'execution',execution:'running',repair:{automatic:true}} as Task;
    expect(taskStatus(repairing)).toBe('Fixing checks');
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
