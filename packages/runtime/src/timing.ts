import type { Task, TimingState } from '../../contracts/src/index.js';

export function timingState(task: Task): TimingState {
  if (task.stage === 'complete' || task.stage === 'cancelled') return 'finished';
  if (task.stage === 'backlog') return 'backlog';
  if (task.intervention || ['blocked', 'interrupted', 'failed'].includes(task.execution)) return 'blocked';
  if (task.stage === 'results' && task.evidence === 'ready' && task.execution === 'idle') return task.parentTaskId ? 'finished' : 'review';
  return task.execution === 'running' ? 'working' : 'waiting';
}

export function recordTiming(task: Task, at: string, initial = false): void {
  task.timing ??= { partial: !initial, transitions: [], commands: [] };
  const previous = task.timing.transitions.at(-1);
  const state = timingState(task);
  if (previous?.state !== state || previous.stage !== task.stage) task.timing.transitions.push({ at, state, stage: task.stage });
}
