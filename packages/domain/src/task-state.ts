import type { Task } from '../../contracts/src/index.js';

export function canMoveToBacklog(task: Task): boolean {
  return ['planning', 'ready', 'execution', 'validation'].includes(task.stage) &&
    !task.operation && task.integration === 'none' && task.archiveState !== 'archiving';
}
