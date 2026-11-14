import { describe, expect, it, vi } from 'vitest';
import { ActivityLog } from './activity.js';

describe('transient activity', () => {
  it('tracks concurrent tools independently and never retains response text or usage', () => {
    const log = new ActivityLog(vi.fn());
    const run = log.start('Worker is implementing', undefined, 'worker');
    for (const id of ['a', 'b']) log.event(run, 'worker', { type: 'tool', activity: { id, label: 'Reading file', status: 'running' } });
    log.event(run, 'worker', { type: 'tool', activity: { id: 'a', label: 'Reading file', status: 'complete' } });
    log.event(run, 'worker', { type: 'progress', text: 'Private response content' });
    log.event(run, 'worker', { type: 'usage', usage: { status: 'measured', totalTokens: 99 } });
    expect(log.snapshot().entries.filter(entry => entry.status === 'running')).toHaveLength(2);
    expect(JSON.stringify(log.snapshot())).not.toMatch(/Private response|totalTokens/);
    log.finish(run, 'complete');
    expect(log.snapshot().entries.find(entry => entry.id.endsWith('/b'))?.status).toBe('interrupted');
    expect(log.snapshot().entries.some(entry => entry.status === 'running')).toBe(false);
    const finished = log.snapshot();
    log.event(run, 'worker', { type: 'tool', activity: { id: 'late', label: 'Late tool', status: 'running' } });
    expect(log.snapshot()).toEqual(finished);
  });
  it('bounds repeated events and text, preserves active runs, and returns isolated snapshots', () => {
    const log = new ActivityLog(vi.fn());
    const run = log.start('Worker', undefined, 'worker');
    for (let i = 0; i < 100; i++) log.event(run, 'worker', { type: 'tool', activity: { id: String(i), label: 'x'.repeat(1000), detail: 'y'.repeat(1000), status: 'complete' } });
    const snapshot = log.snapshot();
    expect(snapshot.entries).toHaveLength(60);
    expect(snapshot.entries[0].id).toBe(run);
    expect(snapshot.entries.at(-1)!.detail).toHaveLength(300);
    snapshot.entries.length = 0;
    expect(log.snapshot().entries).toHaveLength(60);
    log.stop();
    expect(log.snapshot().entries.some(entry => entry.status === 'running')).toBe(false);
  });
});
