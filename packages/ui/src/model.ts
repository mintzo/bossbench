import type { Stage, Task } from '../../contracts/src/index';

export const providerNames = { fake: 'Demo agent', codex: 'Codex', claude: 'Claude Code' } as const;
export const stageNames: Record<Stage, string> = {
  backlog: 'Backlog', planning: 'Planning', ready: 'Queued', execution: 'Working', validation: 'Checking',
  results: 'Results ready', applying: 'Applying', complete: 'Complete', cancelled: 'Cancelled',
};
export const columns = [
  { id: 'backlog', label: 'Backlog', description: 'Ideas for when you’re ready', dot: 'slate' },
  { id: 'progress', label: 'In progress', description: 'Your team is on it', dot: 'blue' },
  { id: 'results', label: 'Ready for review', description: 'Inspect or complete directly', dot: 'amber' },
  { id: 'complete', label: 'Complete', description: 'Applied and verified', dot: 'green' },
] as const;
export type ColumnId = typeof columns[number]['id'];
export function columnFor(task: Task): ColumnId {
  if (task.stage === 'complete') return 'complete';
  if (task.stage === 'backlog' || task.stage === 'cancelled') return 'backlog';
  if (task.stage === 'results') return 'results';
  return 'progress';
}
export function canComplete(task: Task): boolean {
  return task.stage === 'results' && task.evidence === 'ready' && !!task.result &&
    !['running', 'queued'].includes(task.execution) && !['queued', 'preparing', 'applying', 'applied'].includes(task.integration);
}
export function needsAnswer(task: Task): boolean { return !!task.intervention; }
export function needsRecovery(task: Task): boolean {
  return ['failed', 'interrupted', 'blocked'].includes(task.execution) || task.integration === 'failed';
}
export function latestUpdate(task: Task): string {
  return task.intervention?.prompt || task.operation?.error || task.history.at(-1)?.message || task.plan?.summary || task.description;
}
export function timeLabel(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Recently';
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(date);
}
