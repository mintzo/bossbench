import React from 'react';
import type { ActivityEntry, ProjectView, ProviderStatus, ResultManifest, Task } from '../../../contracts/src/index';
import { hasRunningTickets, needsAttention, providerNames, stageNames, taskStatus, timeLabel } from '../model';
import { taskConfiguration } from '../operations';
import { readableEvent } from '../task-timeline';
import { duration, summarizeRuns } from '../usage';
import { AgentBadge } from './AgentBadge';
import { Icon } from './primitives';

const compactNumber = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 2 });
const roles = { boss: 'Boss', worker: 'Worker', reviewer: 'Reviewer', integrator: 'Integration worker' };

export function TaskDetailHeader({ task, project, providers, children, parent, result, revision, current, reviewable, now, onAttention, onOpenTask }: {
  task: Task; project: ProjectView; providers: ProviderStatus[]; children: Task[]; parent?: Task;
  result?: ResultManifest; revision?: number; current: boolean; reviewable: boolean; now: number;
  onAttention: () => void; onOpenTask: (id: string) => void;
}) {
  const attention = needsAttention(task);
  const ticketAttention = !attention && children.some(needsAttention);
  const configuration = taskConfiguration(task, project);
  const status = taskStatus(task, project.tasks);
  const activeTask = task.execution === 'running' ? task :
    hasRunningTickets(task, project.tasks) ? children.find(child => child.execution === 'running' && !needsAttention(child)) : undefined;
  const activeRun = activeTask?.runs.findLast(run => run.status === 'running');
  const live = activeTask && project.taskActivity?.[activeTask.id];
  const latest = live?.entries.reduce<ActivityEntry | undefined>((last, entry) =>
    !last || entry.updatedAt > last.updatedAt ? entry : last, undefined);
  const action = live?.entries.findLast(entry => entry.status === 'running') ?? latest;
  const lastHistory = activeTask?.history.at(-1);
  const actionLabel = action?.label ?? lastHistory?.message;
  const liveAction = actionLabel && readableEvent(actionLabel, 'Agent activity').title;
  const lastUpdateAt = latest?.updatedAt ?? lastHistory?.at;
  const activeAgent = activeRun?.actualConfiguration ?? activeRun?.configuration ?? (activeTask && taskConfiguration(activeTask, project));
  const usage = summarizeRuns([...task.runs, ...children.flatMap(child => child.runs)], now);
  const checks = current && task.operation?.checks.length ? task.operation.checks : result?.checks ?? [];
  const passed = checks.filter(check => check.status === 'passed').length;
  const lastApproval = task.acceptanceHistory?.at(-1)?.resultId ?? task.acceptedResultId;
  const needsDecision = reviewable && current && task.decision !== 'approved';
  const newDecision = needsDecision && revision !== undefined && revision > 1;
  return <header className="task-drawer-header">
    <div className="task-header-context">
      <span className="task-project-name">{project.name}</span>
      {attention || ticketAttention
        ? <button className="detail-status task-status-action" onClick={onAttention}>{ticketAttention ? 'Ticket needs attention' : status}<Icon name="chevron" size={12}/></button>
        : <span className={task.stage === 'complete' ? 'detail-status task-status-complete' : 'detail-status'}>{status}</span>}
      {needsDecision && <span className="task-review-needed">Review required</span>}
    </div>
    <h1 title={task.title}>{task.title}</h1>
    <div className="task-header-meta">
      <AgentBadge configuration={configuration} providers={providers} custom={task.configurationMode === 'override'}/>
      <span>{providerNames[configuration.provider]}</span>
      {revision !== undefined && <span className="task-revision-marker">{current ? 'Current revision' : 'Earlier revision'} · {revision}</span>}
      {parent && <button className="parent-link" onClick={() => onOpenTask(parent.id)}>Part of {parent.title} <Icon name="arrow" size={12}/></button>}
    </div>
    {current && activeTask && task.stage !== 'cancelled' ? <div className="task-header-live">
      <span className="status-dot blue"/>
      <div><strong>{activeRun ? roles[activeRun.role] : stageNames[activeTask.stage]}{activeAgent && ` · ${providerNames[activeAgent.provider]}`}</strong>
        {liveAction && <span className="task-live-action" title={liveAction}>{liveAction}</span>}
      </div>
      <span className="task-live-phase">{stageNames[activeTask.stage]}{lastUpdateAt && <> · <time dateTime={lastUpdateAt}>{timeLabel(lastUpdateAt)}</time></>}</span>
    </div> : !(current && attention) && (result || usage.runCount > 0) && <dl className="task-header-metrics">
      <div><dt>Verification</dt><dd>{checks.length ? `${passed}/${checks.length}` : '—'}<small>{checks.length ? task.operation?.checks === checks ? 'Integration checks passed' : 'Checks passed' : 'No checks recorded'}</small></dd></div>
      <div><dt>Agent work</dt><dd>{usage.runCount ? duration(usage.agentMilliseconds) : '—'}<small>{usage.runCount ? `Across ${usage.runCount} ${usage.runCount === 1 ? 'run' : 'runs'}` : 'No runs recorded'}</small></dd></div>
      <div><dt>Usage</dt><dd title={usage.totalTokens?.toLocaleString()}>{usage.totalTokens === undefined ? '—' : compactNumber.format(usage.totalTokens)}<small>{usage.tokenStatus === 'measured' ? 'Tokens measured' : usage.tokenStatus === 'partial' ? 'Tokens partially measured' : 'Tokens unavailable'}</small></dd></div>
    </dl>}
    {newDecision && <p className="task-review-notice"><Icon name="alert" size={15}/><span><strong>New revision needs a decision.</strong> {lastApproval && lastApproval !== result?.id ? 'The previous approval applies to an earlier revision.' : 'Review the updated evidence before approving.'}</span></p>}
  </header>;
}
