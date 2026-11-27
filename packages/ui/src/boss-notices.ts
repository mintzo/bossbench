import type { ProjectView, Task } from '../../contracts/src/index';
import { needsAttention } from './model';

export interface BossNotice {
  id: string;
  title: string;
  detail: string;
  actionLabel: string;
  taskId?: string;
  interventionId?: string;
  eventId?: string;
  compareWith?: string[];
  conversationId?: string;
}

export function bossNotices(project: ProjectView): BossNotice[] {
  const notices: BossNotice[] = [];
  const approvals = new Set<string>();
  for (const event of project.conversation?.activity ?? []) {
    if (event.status !== 'awaiting-approval' || approvals.has(event.turnId)) continue;
    const turn = project.conversation?.turns.find(item => item.id === event.turnId);
    if (!turn) continue;
    approvals.add(turn.id);
    notices.push({ id: 'approval-' + turn.id, title: 'Boss needs approval', detail: event.label,
      actionLabel: 'Review proposal', eventId: event.id, conversationId: turn.conversationId ?? 'project' });
  }

  const dependants = new Map<string, Task[]>();
  for (const task of project.tasks) {
    if (task.execution !== 'waiting' && task.execution !== 'queued') continue;
    for (const id of task.dependsOn ?? []) {
      const waiting = dependants.get(id) ?? [];
      waiting.push(task);
      dependants.set(id, waiting);
    }
  }
  for (const task of project.tasks) {
    const intervention = task.intervention;
    const blocked = dependants.get(task.id) ?? [];
    if (intervention || needsAttention(task) || task.stage === 'cancelled' && blocked.length) {
      const detail = intervention?.prompt || task.operation?.error || task.waitingReason || task.history.at(-1)?.message;
      const cascade = blocked.length ? 'Holding up ' + blocked.map(item => item.title).join(', ') + '.' : '';
      notices.push({
        id: intervention?.id ?? [task.id, task.operation?.id ?? task.runs.at(-1)?.id ?? task.history.at(-1)?.id ?? task.execution].join('/'),
        title: task.title, detail: [detail, cascade].filter(Boolean).join(' ') || 'This task needs attention.',
        actionLabel: intervention ? 'Review decision' : 'Discuss blocker', taskId: task.id, interventionId: intervention?.id,
      });
    }
  }

  const scopes = new Map<string, Task[]>();
  for (const task of project.tasks) {
    if (!['planning', 'ready', 'execution', 'validation'].includes(task.stage)) continue;
    const scope = task.description.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!scope) continue;
    const matches = scopes.get(scope) ?? [];
    matches.push(task);
    scopes.set(scope, matches);
  }
  for (const matches of scopes.values()) {
    if (matches.length < 2) continue;
    const family = new Set(matches.map(task => task.id));
    const independent = matches.filter(task => !task.parentTaskId || !family.has(task.parentTaskId)).sort((a, b) => a.id.localeCompare(b.id));
    if (independent.length < 2) continue;
    const [first, ...others] = independent;
    notices.push({ id: 'overlap/' + independent.map(task => task.id).join('/'), title: 'Tasks share the same brief',
      detail: independent.map(task => task.title).join(' · '), actionLabel: 'Compare tasks',
      taskId: first.id, compareWith: others.map(task => task.id) });
  }

  // Only announce a milestone when the project has finished every active outcome.
  const outcomes = project.tasks.filter(task => !task.parentTaskId && task.stage !== 'cancelled');
  if (outcomes.length && outcomes.every(task => task.stage === 'complete')) {
    const latest = outcomes.reduce((a, b) => a.updatedAt > b.updatedAt ? a : b);
    notices.push({ id: 'milestone-' + latest.id + '-' + (latest.operation?.id ?? latest.updatedAt),
      title: 'Project milestone complete', detail: outcomes.length === 1 ? 'The project outcome is complete.' : 'All ' + outcomes.length + ' outcomes are complete.',
      actionLabel: 'Review project', conversationId: 'project' });
  }
  return notices;
}
