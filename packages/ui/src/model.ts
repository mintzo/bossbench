import type { Stage, Task, TaskActivity } from '../../contracts/src/index';
import { canMoveToBacklog } from '../../domain/src/task-state';
import { reassessingRepair } from './recovery';
export { canMoveToBacklog };

export const providerNames = { fake: 'Demo agent', codex: 'Codex', claude: 'Claude Code' } as const;
export const stageNames: Record<Stage, string> = {
  backlog: 'Backlog', planning: 'Planning', ready: 'Queued', execution: 'Working', validation: 'Checking',
  results: 'Results ready', applying: 'Applying', complete: 'Complete', cancelled: 'Cancelled',
};
export const columns = [
  { id: 'backlog', label: 'Backlog', description: 'Ideas for when you’re ready', dot: 'slate' },
  { id: 'progress', label: 'In progress', description: 'Your team is on it', dot: 'blue' },
  { id: 'attention', label: 'Needs attention', description: 'See what is needed from you', dot: 'amber' },
  { id: 'results', label: 'Ready for review', description: 'Inspect or complete directly', dot: 'violet' },
  { id: 'complete', label: 'Complete', description: 'Applied and verified', dot: 'green' },
] as const;
export type ColumnId = typeof columns[number]['id'];
export function columnFor(task: Task, tasks: readonly Task[] = []): ColumnId {
  if (needsAttention(task) || tasks.some(child => task.childTaskIds?.includes(child.id) && needsAttention(child))) return 'attention';
  return columnForStage(task.stage);
}
function columnForStage(stage: Stage): ColumnId {
  if (stage === 'complete') return 'complete';
  if (stage === 'backlog' || stage === 'cancelled') return 'backlog';
  if (stage === 'results') return 'results';
  return 'progress';
}
export function inProgressSince(task: Task, children: readonly Task[], activity?: TaskActivity): string | undefined {
  if (columnFor(task, children) !== 'progress') return;
  const transitions = task.timing?.transitions ?? [];
  const lastExit = transitions.findLastIndex(transition => transition.state === 'blocked' || columnForStage(transition.stage) !== 'progress');
  const entry = transitions[lastExit + 1];
  if (entry) return entry.at;
  if (task.execution === 'running') {
    return activity?.entries.find(entry => entry.source === 'runtime' && entry.label === 'Starting task')?.startedAt;
  }
}
function hasStableResult(task: Task): boolean {
  return task.stage === 'results' && task.evidence === 'ready' && !!task.result &&
    task.execution === 'idle' && task.integration === 'none' && !needsAttention(task);
}
export function canComplete(task: Task): boolean {
  return !task.parentTaskId && hasStableResult(task);
}
// Delegated work finishes before the user accepts and applies the combined outcome.
// Derive this from current evidence so retained tickets need no record migration.
export function isTicketComplete(task: Task): boolean {
  return !!task.parentTaskId && !needsAttention(task) && (task.stage === 'complete' || hasStableResult(task));
}
export type ColumnDropAction = 'startTask' | 'moveToBacklog' | 'complete';
export function canStartTask(task: Task): boolean {
  return ['backlog', 'cancelled'].includes(task.stage) && task.execution === 'idle' &&
    task.archiveState !== 'archiving' && !needsAttention(task);
}
export const columnDropLabels: Record<ColumnDropAction, string> = {
  startTask: 'Drop to start task',
  moveToBacklog: 'Drop to move to backlog',
  complete: 'Drop to accept and apply',
};
export function columnDropAction(task: Task, column: ColumnId): ColumnDropAction | undefined {
  if (task.archiveState === 'archiving') return;
  if (column === 'progress' && canStartTask(task)) return 'startTask';
  if (column === 'backlog' && canMoveToBacklog(task)) return 'moveToBacklog';
  if (column === 'complete' && canComplete(task)) return 'complete';
}
export function canDragTask(task: Task): boolean {
  return columns.some(column => columnDropAction(task, column.id) !== undefined);
}
export function needsAnswer(task: Task): boolean { return task.intervention?.kind === 'question' || task.intervention?.kind === 'permission'; }
export function needsRecovery(task: Task): boolean {
  return task.intervention?.kind === 'recovery' || ['failed', 'interrupted', 'blocked'].includes(task.execution) || task.integration === 'failed';
}
export function needsAttention(task: Task): boolean { return needsAnswer(task) || needsRecovery(task); }
export function hasRunningTickets(task: Task, tasks: readonly Task[] = []): boolean {
  // A parent waits in the scheduler while its delegated tickets do the work.
  return ['ready', 'execution', 'validation'].includes(task.stage) && !needsAttention(task) &&
    (task.execution === 'queued' || task.execution === 'waiting') &&
    tasks.some(child => task.childTaskIds?.includes(child.id) && child.execution === 'running' &&
      !['backlog', 'results', 'complete', 'cancelled'].includes(child.stage) && !needsAttention(child));
}
export function isWaiting(task: Task, tasks: readonly Task[] = []): boolean {
  return (task.execution === 'queued' || task.execution === 'waiting') && !hasRunningTickets(task, tasks);
}
export function taskStatus(task: Task, tasks: readonly Task[] = []): string {
  if (task.intervention?.kind === 'permission') return 'Permission needed';
  if (task.intervention?.kind === 'question') return 'Needs your answer';
  if (needsRecovery(task) || task.intervention?.kind === 'recovery') return 'Needs attention';
  if (isTicketComplete(task)) return 'Ticket complete';
  if (hasRunningTickets(task, tasks)) return 'Working';
  if (task.execution === 'waiting') return 'Waiting';
  if (task.execution === 'queued') return 'Queued';
  if (task.execution === 'running' && reassessingRepair(task)) return 'Reassessing repair';
  if (task.repair?.automatic && task.execution === 'running' && task.repair.setup) return 'Fixing project setup';
  if (task.repair?.reviewIssue && task.execution === 'running' && task.stage !== 'validation') return 'Repairing review finding';
  if (task.repair?.automatic && task.execution === 'running' && task.stage !== 'validation') return 'Fixing checks';
  return stageNames[task.stage];
}
export function canEditTaskScheduling(task: Task): boolean {
  return task.runs.length === 0 && (task.stage === 'backlog' || isWaiting(task));
}
export function parseResourceKeys(value: string): string[] {
  return [...new Set(value.split(/[,\n]/).map(key => key.trim()).filter(Boolean))];
}
export function latestUpdate(task: Task): string {
  return task.intervention?.prompt || task.waitingReason || task.operation?.error || task.history.at(-1)?.message || task.plan?.summary || task.description;
}
export function timeLabel(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Recently';
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(date);
}
