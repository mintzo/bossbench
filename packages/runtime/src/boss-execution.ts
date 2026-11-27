import { randomUUID } from 'node:crypto';
import type { BossChatAction, BossExecutionEvent, ProjectRecord } from '../../contracts/src/index.js';

const labels: Record<BossChatAction['type'], string> = {
  createTask: 'Create task',
  updateTask: 'Update task details',
  startTask: 'Queue task',
  moveToBacklog: 'Move task to backlog',
  archiveTask: 'Archive task',
  cancelTask: 'Cancel task',
  answerQuestion: 'Answer worker question',
  updateDependencies: 'Update task dependencies',
  updateProjectRequirements: 'Change project requirements',
};

export function makeBossEvents(record: ProjectRecord, turnId: string, actions: BossChatAction[]): BossExecutionEvent[] {
  return actions.map(action => {
    const task = 'taskId' in action ? record.tasks.find(item => item.id === action.taskId) : undefined;
    const family = task && ['archiveTask', 'cancelTask', 'startTask', 'moveToBacklog'].includes(action.type)
      ? [task.id, ...(task.childTaskIds ?? [])] : task ? [task.id] : [];
    const taskIds = action.type === 'updateDependencies' ? [...new Set([...family, ...action.dependsOn.filter(id => record.tasks.some(item => item.id === id))])] : family;
    const expectedRevisions = Object.fromEntries(record.tasks.filter(item => taskIds.includes(item.id)).map(item => [item.id, item.revision]));
    return {
      id: `action-${randomUUID()}`, kind: action.type, turnId, action, expectedRevisions,
      label: action.type === 'createTask' && action.start ? 'Create and queue task' : labels[action.type],
      status: 'running', taskIds, startedAt: new Date().toISOString(),
      ...(action.type === 'updateProjectRequirements' ? { previousRequirements: record.requirements ?? '' } : {}),
    };
  });
}

export function requiresBossApproval(events: BossExecutionEvent[]): boolean {
  const stopped = new Set(events.filter(event => ['moveToBacklog','cancelTask'].includes(event.kind)).flatMap(event => event.taskIds));
  return stopped.size > 1 || events.some(event => event.kind === 'archiveTask' || event.kind === 'updateProjectRequirements');
}

export function checkBossPreview(record: ProjectRecord, events: BossExecutionEvent[]): void {
  for (const event of events) {
    if (Object.entries(event.expectedRevisions ?? {}).some(([id, revision]) => record.tasks.find(task => task.id === id)?.revision !== revision)) {
      throw new Error('A task has changed since this preview. Ask Boss to review its current state.');
    }
    if (event.kind === 'updateProjectRequirements' && (record.requirements ?? '') !== event.previousRequirements) {
      throw new Error('The project requirements have changed since this preview. Ask Boss for a fresh proposal.');
    }
  }
}
