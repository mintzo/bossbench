import React from 'react';
import type { ActivityEntry, ProjectView, ProviderStatus, ResultManifest, Task } from '../../../contracts/src/index';
import { hasRunningTickets, needsAttention, providerNames, stageNames, taskStatus, timeLabel } from '../model';
import { taskConfiguration } from '../operations';
import { readableEvent } from '../task-timeline';
import { duration, summarizeRuns } from '../usage';
import { AgentBadge } from './AgentBadge';
import { roleName, UsageRoleAvatar } from './UsageRole';
import { Icon } from './primitives';

export function TaskDetailHeader({ compact, fileCount, task, project, providers, children, parent, result, revision, current, reviewable, now, onAttention, onOpenTask }: {
  fileCount?: {count:number; truncated:boolean}; compact?: boolean; task: Task; project: ProjectView; providers: ProviderStatus[]; children: Task[]; parent?: Task;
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
  const checks = result?.checks ?? [];
  const integration = current && result && task.operation?.resultId === result.id ? task.operation.checks : [];
  const passed = checks.filter(check => check.status === 'passed').length;
  const lastApproval = task.acceptanceHistory?.at(-1)?.resultId ?? task.acceptedResultId;
  const needsDecision = reviewable && current && task.decision !== 'approved';
  const newDecision = needsDecision && revision !== undefined && revision > 1;
  if (compact && result) return <header className="task-drawer-header studio-header">
    <h1 title={task.title}>{task.title}</h1>
    <div className="studio-header-meta">
      {attention || ticketAttention ? <button className="text-button" onClick={onAttention}>{ticketAttention ? 'Ticket needs attention' : status}<Icon name="chevron" size={12}/></button> :
        <strong data-complete={current && task.stage === 'complete'}>{current ? needsDecision ? 'Ready for review' : status : 'Earlier revision'}</strong>}
      {result.checks.length > 0 && <span>{result.checks.filter(check => check.status === 'passed').length}/{result.checks.length} revision checks passed</span>}
      {usage.runCount > 0 && <span>{duration(usage.agentMilliseconds)} agent work</span>}
      {fileCount && <span>{fileCount.count}{fileCount.truncated ? '+' : ''} {fileCount.count === 1 ? 'file' : 'files'} changed</span>}
      {parent && <button className="text-button" onClick={() => onOpenTask(parent.id)}>Part of {parent.title}</button>}
    </div>
    {newDecision && <p className="studio-revision-notice"><strong>New revision needs a decision.</strong> Earlier decisions are in review history.</p>}
  </header>;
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
      <AgentBadge configuration={configuration} providers={providers} custom={task.configurationMode === 'override'}
        role={activeTask?.id === task.id ? activeRun?.role : undefined}/>
      <span>{providerNames[configuration.provider]}</span>
      {revision !== undefined && <span className="task-revision-marker">{current ? 'Current revision' : 'Earlier revision'} · {revision}</span>}
      {parent && <button className="parent-link" onClick={() => onOpenTask(parent.id)}>Part of {parent.title} <Icon name="arrow" size={12}/></button>}
    </div>
    {current && activeTask && task.stage !== 'cancelled' ? <div className="task-header-live">
      {activeRun ? <UsageRoleAvatar role={activeRun.role} size={22} active/> : <span className="status-dot blue"/>}
      <div><strong>{activeRun ? roleName(activeRun.role) : stageNames[activeTask.stage]}{activeAgent && ` · ${providerNames[activeAgent.provider]}`}</strong>
        {liveAction && <span className="task-live-action" title={liveAction}>{liveAction}</span>}
      </div>
      <span className="task-live-phase">{stageNames[activeTask.stage]}{lastUpdateAt && <> · <time dateTime={lastUpdateAt}>{timeLabel(lastUpdateAt)}</time></>}</span>
    </div> : !(current && attention) && (result || usage.runCount > 0) && <dl className="task-header-metrics">
      <div><dt>Verification</dt><dd>{checks.length ? `${passed}/${checks.length}` : '—'}<small>{checks.length ? 'Revision checks passed' : 'No checks recorded'}</small></dd></div>
      <div><dt>Agent work</dt><dd>{usage.runCount ? duration(usage.agentMilliseconds) : '—'}<small>{usage.runCount ? `Across ${usage.runCount} ${usage.runCount === 1 ? 'run' : 'runs'}` : 'No runs recorded'}</small></dd></div>
      {!!integration.length && <div><dt>Integration</dt><dd>{integration.filter(check => check.status === 'passed').length}/{integration.length}<small>Integration checks passed</small></dd></div>}
    </dl>}
    {newDecision && <p className="task-review-notice"><Icon name="alert" size={15}/><span><strong>New revision needs a decision.</strong> {lastApproval && lastApproval !== result?.id ? 'The previous approval applies to an earlier revision.' : 'Review the updated evidence before approving.'}</span></p>}
  </header>;
}
