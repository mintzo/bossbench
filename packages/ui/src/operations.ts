import type { ActivityEntry, ProjectRecipe, ProjectView, RunRole, Task, TaskActivity } from '../../contracts/src/index';
import { nextTaskAgentRole, taskAgentConfiguration } from '../../contracts/src/agents';
import { hasRunningTickets, needsAnswer, needsAttention } from './model';

export const phases = ['Plan', 'Build', 'Test', 'Verify', 'Apply'] as const;
type Phase = (typeof phases)[number];

export function isWorking(task: Task): boolean {
  return task.execution === 'running' && task.stage !== 'cancelled' && task.stage !== 'backlog' && !needsAttention(task);
}

export function taskConfiguration(task: Task, project: ProjectView) {
  const run = task.runs.findLast(run => run.status === 'running');
  return run?.actualConfiguration ?? run?.configuration ?? taskAgentConfiguration(project, task, nextTaskAgentRole(task));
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

function livePhase(task: Task, entry: ActivityEntry | undefined, checking: boolean): Phase {
  if (task.stage === 'applying') return 'Apply';
  if (entry?.kind === 'check') return 'Test';
  if (task.stage === 'validation') return checking ? 'Test' : 'Verify';
  if (task.stage === 'planning') return 'Plan';
  return 'Build';
}

export function currentAction(task: Task, activity?: TaskActivity, recipe?: ProjectRecipe) {
  const entries = activity?.entries ?? [];
  const entry = entries.findLast(entry => entry.status === 'running');
  const check = entries.findLastIndex(entry => entry.kind === 'check');
  const review = entries.findLastIndex(entry => entry.role === 'reviewer');
  const checking = !!(recipe?.check.length || recipe?.browserCheck?.length || check !== -1) &&
    entry?.kind !== 'capture' && review <= check;
  const phase = livePhase(task, entry, checking);
  const fallback: Record<Phase, string> = {
    Plan: 'Planning the task', Build: 'Preparing the task workspace', Test: 'Preparing project checks',
    Verify: 'Verifying the result', Apply: 'Applying accepted changes',
  };
  const completed = new Set<Phase>();
  if (task.plan) completed.add('Plan');
  if (task.runs.some(run => run.role === 'worker' && run.status === 'complete')) completed.add('Build');
  if (phase === 'Verify' && entries[check]?.status === 'complete') completed.add('Test');
  if (task.stage === 'applying' && task.result) {
    if (task.result.checks.some(check => check.command !== 'Independent agent review' && check.status === 'passed')) completed.add('Test');
    completed.add('Verify');
  }
  return {
    phase, completed,
    label: entry ? activityLabel(entry) : fallback[phase],
    detail: entry?.detail,
    toolRunning: !!entry?.kind,
    icon: actionIcon(phase, entry),
  };
}

function actionIcon(phase: Phase, entry?: ActivityEntry): FeedEvent['icon'] | 'terminal' | 'folder' {
  if (entry?.kind === 'check') return 'flask';
  if (entry?.kind === 'capture') return 'folder';
  if (entry?.label === 'Running Git operation') return 'branch';
  if (entry?.label === 'Running command' || entry?.kind === 'tool' && entry.source === 'runtime') return 'terminal';
  return phase === 'Build' ? 'code' : phase === 'Apply' ? 'branch' : 'activity';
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
  role?: RunRole;
  category: 'activity' | 'active' | 'errors' | 'decisions' | 'completions';
  tone: 'blue' | 'green' | 'amber' | 'red' | 'slate' | 'violet';
  icon: 'activity' | 'check' | 'alert' | 'clock' | 'code' | 'branch' | 'flask' | 'chat' | 'retry' | 'spark';
}

export function projectFeed(projects: readonly ProjectView[]): FeedEvent[] {
  const events: FeedEvent[] = [];
  for (const project of projects) for (const task of project.tasks) {
    const activity = project.taskActivity?.[task.id];
    const working = isWorking(task);
    const current = working ? activity?.entries.findLast(entry => entry.status === 'running') : undefined;
    for (const entry of activity?.entries ?? []) {
      if (entry.status === 'running' && entry !== current) continue;
      if (entry.status === 'interrupted' && entry.parentId) continue;
      const failed = entry.status === 'failed';
      const running = entry.status === 'running';
      const milestone = entry.status === 'complete' && (entry.kind === 'check' || entry.kind === 'capture' || !!entry.role && !entry.kind && !entry.parentId);
      events.push({
        id: entry.id, project, task, at: entry.updatedAt, label: activityLabel(entry), role: entry.role,
        detail: entry.kind === 'check' || /^(Editing|Writing) file/.test(entry.label) ? entry.detail : undefined,
        category: failed ? 'errors' : running ? 'active' : milestone ? 'completions' : 'activity',
        tone: failed ? 'red' : running ? 'blue' : milestone ? 'green' : 'slate',
        icon: failed ? 'alert' : entry.kind === 'check' ? 'flask' : entry.detail ? 'code' : milestone ? 'check' : 'activity',
      });
    }
    if (working && !activity?.entries.length) {
      const transition = task.timing?.transitions.at(-1);
      const run = task.runs.findLast(candidate => candidate.status === 'running');
      const at = activity?.lastEventAt ?? run?.startedAt ?? (transition?.state === 'working' ? transition.at : undefined);
      if (at) {
        events.push({ id: `${task.id}-working`, project, task, at, label: currentAction(task, activity, project.recipe).label, role: run?.role, category: 'active', tone: 'blue', icon: 'activity' });
      }
    }
    let awaitingResume = false;
    for (const [index, transition] of (task.timing?.transitions ?? []).entries()) {
      if (transition.state === 'working' && awaitingResume) {
        events.push({ id: `${task.id}-resumed-${index}`, project, task, at: transition.at, label: 'Work resumed', category: 'activity', tone: 'blue', icon: 'retry' });
      }
      if (transition.state !== 'waiting') awaitingResume = transition.state === 'blocked';
    }
    for (const entry of task.history) {
      // The runtime records submitted answers in history even after the intervention closes.
      if (entry.message.startsWith('You: ')) {
        events.push({ id: entry.id, project, task, at: entry.at, label: 'Answer received', category: 'decisions', tone: 'amber', icon: 'chat' });
      }
    }
    if (task.result && task.evidence === 'ready') {
      events.push({
        id: task.result.id, project, task, at: task.result.createdAt,
        label: task.parentTaskId ? 'Ticket verified' : 'Result ready for review',
        category: 'completions', tone: task.parentTaskId ? 'green' : 'violet', icon: task.parentTaskId ? 'check' : 'spark',
      });
    }
    if (task.stage === 'complete' && !task.parentTaskId) {
      const commit = task.operation?.appliedCommit;
      events.push({
        id: `${task.id}-complete`, project, task, at: task.timing?.transitions.findLast(event => event.stage === 'complete')?.at ?? task.updatedAt,
        label: commit ? `Changes applied to ${project.primaryBranch}` : 'Result accepted',
        detail: commit?.slice(0, 8), category: 'completions', tone: 'green', icon: commit ? 'branch' : 'check',
      });
    }
    if (needsAttention(task)) {
      const decision = needsAnswer(task);
      events.push({
        id: task.intervention?.id ?? `${task.id}-attention`, project, task, at: task.intervention?.createdAt ?? task.updatedAt,
        label: task.intervention?.kind === 'permission' ? 'Permission needed' : task.intervention?.kind === 'question' ? 'Needs your input' : 'Recovery needed',
        category: decision ? 'decisions' : 'errors', tone: decision ? 'amber' : 'red', icon: decision ? 'chat' : 'alert',
      });
    }
  }
  return events.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

export function relativeTime(at: string, now: number): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(at)) / 1000));
  if (seconds < 5) return 'Just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / 1440)}d ago`;
}
