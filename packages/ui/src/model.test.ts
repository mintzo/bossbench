import { describe, expect, it } from 'vitest';
import type { Task } from '../../contracts/src/index';
import { canComplete, columnFor } from './model';

const ready = { stage: 'results', execution: 'idle', evidence: 'ready', integration: 'none', result: { id: 'result-1' } } as Task;
describe('result acceptance controls', () => {
  it('allows direct completion of a stable result without any inspection record', () => {
    expect(canComplete(ready)).toBe(true);
  });
  it('does not offer completion for moving or superseded results', () => {
    expect(canComplete({ ...ready, execution: 'running' })).toBe(false);
    expect(canComplete({ ...ready, evidence: 'superseded' })).toBe(false);
    expect(canComplete({ ...ready, result: undefined })).toBe(false);
  });
  it('keeps applying work out of the Complete column', () => {
    const applying = { ...ready, stage: 'applying' as const, integration: 'applying' as const };
    expect(columnFor(applying)).toBe('progress');
    expect(canComplete(applying)).toBe(false);
  });
});
