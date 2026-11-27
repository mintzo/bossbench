import React from 'react';
import type { ActivityEntry, ProjectView, ProviderStatus, ResultManifest, Task } from '../../../contracts/src/index';
import { needsAttention, providerNames, stageNames, taskStatus, timeLabel } from '../model';
import { liveTask, taskConfiguration } from '../operations';
import { readableEvent } from '../task-timeline';
import { duration, summarizeRuns } from '../usage';
import { AgentBadge } from './AgentBadge';
import { roleName, UsageRoleAvatar } from './UsageRole';
import { Icon } from './primitives';
import { ReviewLifecycle } from './ReviewLifecycle';

export function TaskDetailHeader({ collapsed, fileCount, task, project, providers, children, parent, result, revision, current, reviewable, now, onAttention, onOpenTask }: {
  fileCount?: { count: number; truncated: boolean }; collapsed: boolean; task: Task; project: ProjectView; providers: ProviderStatus[]; children: Task[]; parent?: Task;
  result?: ResultManifest; revision?: number; current: boolean; reviewable: boolean; now: number;
  onAttention: () => void; onOpenTask: (id: string) => void;
}) {
  const attention = needsAttention(task);
  const ticketAttention = !attention && children.some(needsAttention);
  const configuration = taskConfiguration(task, project);
  const status = taskStatus(task, project.tasks);
  const liveOwner = liveTask(task, project);
  const activeTask = current && liveOwner.execution === 'running' && task.stage !== 'cancelled' ? liveOwner : undefined;
  const activeRun = activeTask?.runs.findLast(run => run.status === 'running');
  const live = activeTask && project.taskActivity?.[activeTask.id];
  const latest = live?.entries.reduce<ActivityEntry | undefined>((last, entry) =>
    !last || entry.updatedAt > last.updatedAt ? entry : last, undefined);
  const action = live?.entries.findLast(entry => entry.status === 'running') ?? latest;
  const lastHistory = activeTask?.history.at(-1);
  const actionLabel = action?.label ?? lastHistory?.message;
  const liveAction = actionLabel && readableEvent(actionLabel, 'Agent activity').title;
  const lastUpdateAt = latest?.updatedAt ?? lastHistory?.at;
  const delegatedAgent = activeTask && activeTask.id !== task.id ? taskConfiguration(activeTask, project) : undefined;
  const usage = summarizeRuns([...task.runs, ...children.flatMap(child => child.runs)], now);
  const checks = result?.checks ?? [];
  const integration = current && result && task.operation?.resultId === result.id ? task.operation.checks : [];
  const passed = checks.filter(check => check.status === 'passed').length;
  const lastApproval = task.acceptanceHistory?.at(-1)?.resultId ?? task.acceptedResultId;
  const needsDecision = reviewable && current && task.decision !== 'approved';
  const newDecision = needsDecision && revision !== undefined && revision > 1;
  const statusLabel = !current ? 'Earlier revision' : needsDecision ? 'Ready for review' : status;
  return <header className="task-drawer-header studio-header">
    <h1 title={task.title}>{task.title}</h1>
    <div className="studio-header-meta">
      <span className="studio-header-agent">
        <AgentBadge configuration={configuration} providers={providers} custom={task.configurationMode === 'override'}/>
        {providerNames[configuration.provider]}
      </span>
      {attention || ticketAttention
        ? <button type="button" className="detail-status task-status-action" onClick={onAttention}>{ticketAttention ? 'Ticket needs attention' : status}<Icon name="chevron" size={12}/></button>
        : <span className={current && task.stage === 'complete' ? 'detail-status task-status-complete' : 'detail-status'}>{statusLabel}</span>}
      {revision !== undefined && (!current || revision > 1) && <span>Revision {revision}</span>}
      {checks.length > 0 && <span>{passed}/{checks.length} revision checks passed</span>}
      {integration.length > 0 && <span>{integration.filter(check => check.status === 'passed').length}/{integration.length} integration checks passed</span>}
      {usage.runCount > 0 && <span>{duration(usage.agentMilliseconds)} agent work</span>}
      {fileCount && <span>{fileCount.count}{fileCount.truncated ? '+' : ''} {fileCount.count === 1 ? 'file' : 'files'} changed</span>}
      {parent && <button type="button" className="text-button" onClick={() => onOpenTask(parent.id)}>Part of {parent.title}<Icon name="arrow" size={12}/></button>}
    </div>
    <div className="studio-header-details" aria-hidden={collapsed || undefined}>
      <div>
        {activeTask && <div className="task-header-live">
          {activeRun ? <UsageRoleAvatar role={activeRun.role} size={20} active/> : <span className="status-dot blue"/>}
          <strong>{activeRun ? roleName(activeRun.role) : stageNames[activeTask.stage]}{delegatedAgent && ` · ${providerNames[delegatedAgent.provider]}`}</strong>
          {liveAction && <span className="task-live-action" title={liveAction}>{liveAction}</span>}
          <span className="task-live-phase">{stageNames[activeTask.stage]}{lastUpdateAt && <> · <time dateTime={lastUpdateAt}>{timeLabel(lastUpdateAt)}</time></>}</span>
        </div>}
        {newDecision && <p className="studio-revision-notice"><strong>New revision needs a decision.</strong> {lastApproval && lastApproval !== result?.id ? 'The previous approval applies to an earlier revision.' : 'Earlier decisions are in review history.'}</p>}
        {current && <ReviewLifecycle task={task}/>}
      </div>
    </div>
  </header>;
}
