import type { ActivityEntry, ProjectView, Task, TaskActivity } from '../../contracts/src/index';
import { hasRunningTickets, needsAttention } from './model';

export const phases = ['Plan', 'Build', 'Test', 'Verify', 'Apply'] as const;
type Phase = (typeof phases)[number];

export function isWorking(task: Task): boolean {
  return task.execution === 'running' && task.stage !== 'cancelled' && task.stage !== 'backlog' && !needsAttention(task);
}

export function taskConfiguration(task: Task, project: ProjectView) {
  const run = task.runs.findLast(run => run.status === 'running');
  return run?.actualConfiguration ?? run?.configuration ?? (task.configurationMode === 'inherit' ? project.defaults : task.configuration);
}

export function liveTask(task: Task, project: ProjectView): Task {
  if (!hasRunningTickets(task, project.tasks)) return task;
  const tickets = project.tasks.filter(ticket => task.childTaskIds?.includes(ticket.id) && isWorking(ticket));
  return tickets.reduce((latest, ticket) =>
    (project.taskActivity?.[ticket.id]?.lastEventAt ?? ticket.updatedAt) > (project.taskActivity?.[latest.id]?.lastEventAt ?? latest.updatedAt) ? ticket : latest,
    tickets[0] ?? task);
}

export function heartbeatMissing(activity: TaskActivity | undefined, now: number): boolean {
  return !!activity?.heartbeatAt && now - Date.parse(activity.heartbeatAt) >= 35_000;
}

function livePhase(task: Task, entry?: ActivityEntry): Phase {
  if (task.stage === 'applying') return 'Apply';
  if (entry?.kind === 'check') return 'Test';
  if (task.stage === 'validation') return 'Verify';
  if (task.stage === 'planning') return 'Plan';
  return 'Build';
}

export function currentAction(task: Task, activity?: TaskActivity) {
  const entry = activity?.entries.findLast(entry => entry.status === 'running');
  const phase = livePhase(task, entry);
  const fallback: Record<Phase, string> = {
    Plan: 'Planning the task', Build: 'Preparing the task workspace', Test: 'Running project checks',
    Verify: 'Verifying the result', Apply: 'Applying accepted changes',
  };
  const startedAt = task.timing?.transitions.findLast(transition => transition.state === 'working')?.at;
  const completed = new Set<Phase>();
  if (task.plan) completed.add('Plan');
  if (task.runs.some(run => run.role === 'worker' && run.status === 'complete')) completed.add('Build');
  if (activity?.entries.some(item => item.kind === 'check' && item.status === 'complete') &&
      !activity.entries.some(item => item.kind === 'check' && ['failed', 'running'].includes(item.status))) completed.add('Test');
  if (task.stage === 'applying' && task.result) {
    if (task.result.checks.some(check => check.status === 'passed') && task.result.checks.every(check => check.status === 'passed')) completed.add('Test');
    completed.add('Verify');
  }
  return {
    phase, completed,
    label: entry ? activityLabel(entry) : fallback[phase],
    detail: entry?.detail,
    startedAt: activity?.entries.find(item => item.label === 'Starting task')?.startedAt ?? startedAt ?? entry?.startedAt,
  };
}

function activityLabel(entry: ActivityEntry): string {
  if (entry.kind === 'check') return { running: 'Running project checks', complete: 'Project check passed', failed: 'Project check failed', interrupted: 'Project check stopped' }[entry.status];
  if (entry.kind === 'capture') return { running: 'Capturing result evidence', complete: 'Result evidence captured', failed: 'Evidence capture failed', interrupted: 'Evidence capture stopped' }[entry.status];
  if (entry.status === 'running') return entry.label;
  if (entry.status === 'failed') return `${entry.label} · failed`;
  if (entry.status === 'interrupted') return `${entry.label} · stopped`;
  const finished: Record<string, string> = {
    'Boss is planning': 'Plan prepared',
    'Worker is implementing': 'Implementation finished',
    'Reviewer is checking the result': 'Agent review finished',
    'Agent is applying accepted changes': 'Integration candidate prepared',
    'Preparing workspace': 'Workspace prepared',
    'Starting task': 'Task started',
    'Editing files': 'Files updated',
    'Editing file': 'File updated',
    'Writing file': 'File written',
    'Running command': 'Command finished',
  };
  return finished[entry.label] ?? `${entry.label} · finished`;
}

export interface FeedEvent {
  id: string;
  project: ProjectView;
  task: Task;
  at: string;
  label: string;
  detail?: string;
  tone: 'blue' | 'green' | 'amber' | 'slate';
  icon: 'activity' | 'check' | 'alert' | 'clock' | 'code' | 'branch' | 'flask';
}

export function projectFeed(projects: readonly ProjectView[]): FeedEvent[] {
  const events: FeedEvent[] = [];
  for (const project of projects) for (const task of project.tasks) {
    const activity = project.taskActivity?.[task.id];
    const current = isWorking(task) ? activity?.entries.findLast(entry => entry.status === 'running') : undefined;
    for (const entry of activity?.entries ?? []) {
      if (entry.status === 'running' && entry !== current) continue;
      if (entry.status === 'interrupted' && entry.parentId) continue;
      events.push({
        id: entry.id, project, task, at: entry.updatedAt, label: activityLabel(entry),
        detail: /^(Editing|Writing) file/.test(entry.label) ? entry.detail : undefined,
        tone: entry.status === 'failed' ? 'amber' : entry.status === 'running' ? 'blue' : entry.status === 'interrupted' ? 'slate' : 'green',
        icon: entry.status === 'failed' ? 'alert' : entry.kind ? 'flask' : entry.detail ? 'code' : entry.status === 'complete' ? 'check' : 'activity',
      });
    }
    if (task.result && task.evidence === 'ready') {
      events.push({
        id: task.result.id, project, task, at: task.result.createdAt,
        label: task.parentTaskId ? 'Ticket verified' : 'Result ready for review',
        tone: 'green', icon: 'check',
      });
    }
    if (task.stage === 'complete' && !task.parentTaskId) {
      const commit = task.operation?.appliedCommit;
      events.push({
        id: `${task.id}-complete`, project, task, at: task.timing?.transitions.findLast(event => event.stage === 'complete')?.at ?? task.updatedAt,
        label: commit ? `Changes applied to ${project.primaryBranch}` : 'Result accepted',
        detail: commit?.slice(0, 8), tone: 'green', icon: commit ? 'branch' : 'check',
      });
    }
    if (needsAttention(task)) {
      events.push({
        id: task.intervention?.id ?? `${task.id}-attention`, project, task, at: task.intervention?.createdAt ?? task.updatedAt,
        label: task.intervention?.kind === 'permission' ? 'Permission needed' : task.intervention?.kind === 'question' ? 'Needs your input' : 'Recovery needed',
        tone: 'amber', icon: 'alert',
      });
    }
  }
  return events.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}
