import React, { useEffect, useRef } from 'react';
import type { ProjectView, ProviderStatus, RecoveryAction, Task } from '../../../contracts/src/index';
import { canComplete, canDragTask, canMoveToBacklog, canStartTask, inProgressSince, isTicketComplete, isWaiting, latestUpdate, needsAttention, needsRecovery, providerNames, taskStatus, timeLabel } from '../model';
import { recoveryActionLabels, recoveryIssue, taskRecovery } from '../recovery';
import { Icon } from './primitives';
import { currentAction, heartbeatMissing, isWorking, liveTask, relativeTime, taskConfiguration } from '../operations';
import { elapsedActivity } from './TaskActivity';
import { AgentBadge } from './AgentBadge';
import { LiveTaskProgress } from './LiveTaskProgress';

interface TaskCardProps {
  task: Task; project: ProjectView; children: Task[]; providers?: ProviderStatus[]; busy: boolean; now: number; connected?: boolean;
  onOpen: () => void; onOpenOverview?: () => void; onComplete: () => void; onStart: () => void; onMoveToBacklog: () => void;
  onAnswer: (answer: string) => Promise<boolean>;
  onRecover: (action: RecoveryAction) => Promise<boolean>;
  onDrag: () => void; onDragEnd: () => void; onApprove: () => void; onRequestChanges: () => void; onArchive: () => void;
}

export function TaskCard({ task, project, children, providers, busy, now, connected = true, onOpen, onOpenOverview = onOpen, onComplete, onStart, onMoveToBacklog, onAnswer, onRecover, onDrag, onDragEnd, onApprove, onRequestChanges, onArchive }: TaskCardProps) {
  const menuRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const dismissOutside = (event: Event) => {
      const menu = menuRef.current;
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    };
    const dismissOnEscape = (event: KeyboardEvent) => {
      const menu = menuRef.current;
      if (event.key === 'Escape' && menu?.open) {
        event.preventDefault();
        menu.open = false;
        menu.querySelector('summary')?.focus();
      }
    };
    document.addEventListener('pointerdown', dismissOutside, true);
    document.addEventListener('focusin', dismissOutside, true);
    document.addEventListener('keydown', dismissOnEscape);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true);
      document.removeEventListener('focusin', dismissOutside, true);
      document.removeEventListener('keydown', dismissOnEscape);
    };
  }, []);
  const ready = canComplete(task), movable = canMoveToBacklog(task), issue = needsAttention(task);
  const answerChoices = task.intervention?.kind === 'question' ? task.intervention.choices : [];
  const recovery = needsRecovery(task) ? taskRecovery(task) : undefined;
  const recoveryActions = recovery && task.intervention?.kind === 'recovery' && ['blocked', 'failed', 'interrupted'].includes(task.execution)
    ? recovery.actions.filter(action => action !== 'extend-timeout') : [];
  const ticketComplete = isTicketComplete(task), finished = ticketComplete || task.stage === 'complete';
  const draggable = !busy && canDragTask(task);
  const childrenNeedingAttention = children.filter(needsAttention).length;
  const focus = liveTask(task, project);
  const activity = project.taskActivity?.[focus.id];
  const working = isWorking(focus);
  const stale = working && heartbeatMissing(activity, now);
  const live = working && connected && !stale;
  const waiting = isWaiting(task, children);
  const action = working ? currentAction(focus, activity, project.recipe) : undefined;
  const progressSince = inProgressSince(task, children, project.taskActivity?.[task.id]);
  const configuration = taskConfiguration(focus, project);
  const status = stale ? 'Possibly stalled' : working ? connected ? 'Working now' : 'Reconnecting' : taskStatus(task, children);
  const tone = issue || working && !live ? 'amber' : finished ? 'green' : working || ready ? 'blue' : 'slate';
  const commit = task.operation?.appliedCommit;
  const checks = task.operation?.checks.length ? task.operation.checks : task.result?.checks;
  const passed = checks?.filter(check => check.status === 'passed').length ?? 0;
  return <article data-task-id={task.id} className={`task-card ${issue || stale || childrenNeedingAttention ? 'needs-attention' : ''} ${finished ? 'completed-card' : ''} ${live ? 'working-card' : ''}`} onClick={event => {
    if (!(event.target as Element).closest('button, a, input, select, textarea, summary, .card-menu')) onOpen();
  }} draggable={draggable} onDragStart={event => { if (!draggable) { event.preventDefault(); return; } event.dataTransfer.setData('text/plain', task.id); event.dataTransfer.effectAllowed = 'move'; onDrag(); }} onDragEnd={onDragEnd}>
    <div className="card-topline">
      <span className={`task-stage ${tone}`} data-working={live}>{live ? <span className="working-dot"/> : (issue || working || finished) && <Icon name={finished ? 'check' : 'alert'} size={13}/>} {status}</span>
      <span className="card-time">{progressSince ? <><Icon name="clock" size={13}/> {elapsedActivity(progressSince, now)}</> : timeLabel(task.updatedAt)}</span>{(ready || movable || (!task.parentTaskId && ['complete', 'cancelled'].includes(task.stage))) && <details className="card-menu" ref={menuRef} onClick={event => {
      const button = (event.target as Element).closest('button');
      if (button && !button.disabled) event.currentTarget.open = false;
    }}><summary aria-label={`Actions for ${task.title}`}>•••</summary><div>{movable && <button disabled={busy} onClick={onMoveToBacklog}>Move to backlog</button>}{ready && <><button disabled={busy || task.decision === 'approved'} onClick={onApprove}>{task.decision === 'approved' ? 'Approved' : 'Approve only'}</button><button disabled={busy} onClick={onRequestChanges}>Request changes</button></>}{!task.parentTaskId && ['complete', 'cancelled'].includes(task.stage) && <button disabled={busy || task.archiveState === 'archiving'} onClick={onArchive}>Archive task</button>}</div></details>}</div>
    <button className="card-title" onClick={onOpen}>{task.title}</button>
    {task.stage === 'backlog' && task.title !== task.description && <p className="card-summary">{task.description}</p>}
    {issue && <button className="card-question" onClick={onOpen}><Icon name="chat" size={15}/><span>{recovery ? recoveryIssue(recovery) : task.intervention?.prompt || latestUpdate(task)}</span><Icon name="chevron" size={12}/></button>}
    {answerChoices.length > 0 && <div className="card-answer-choices" role="group" aria-label="Answer choices">
      {answerChoices.map(choice => <button type="button" className="secondary-button" key={choice} disabled={busy} onClick={() => void onAnswer(choice)}>{choice}</button>)}
    </div>}
    {recoveryActions.length > 0 && <div className="card-recovery-actions" role="group" aria-label="Recovery actions">
      {recoveryActions.map(action => <button type="button" className="secondary-button" key={action} disabled={busy} onClick={() => void onRecover(action)}>{recoveryActionLabels[action]}</button>)}
    </div>}
    {childrenNeedingAttention > 0 && <button className="card-question" onClick={onOpenOverview}><Icon name="alert" size={15}/><span>{childrenNeedingAttention} {childrenNeedingAttention === 1 ? 'ticket needs' : 'tickets need'} your input</span><Icon name="chevron" size={12}/></button>}
    {waiting && !issue && <div className="card-waiting"><Icon name="clock" size={14}/><span>{task.waitingReason || (task.execution === 'queued' ? 'Queued for an available slot' : 'Waiting for prerequisite work')}</span></div>}
    {!finished && <div className="card-meta">
      <AgentBadge configuration={configuration} providers={providers} custom={focus.configurationMode === 'override'} onClick={onOpen}/>
      <strong>{providerNames[configuration.provider]}</strong>
      {working && configuration.model && <span className="card-model" title={configuration.model}>{configuration.model}</span>}
    </div>}
    {action && <>
      <LiveTaskProgress action={action} detail={action.detail || (focus !== task ? focus.title : undefined)} live={live}/>
      <div className="card-signal">{stale ? 'Worker heartbeat missing' : !connected ? 'Waiting for workspace updates' : activity?.lastEventAt ? `Last event · ${relativeTime(activity.lastEventAt, now).toLowerCase()}` : 'Waiting for first event'}</div>
    </>}
    {children.length > 0 && <button className="ticket-progress" onClick={onOpenOverview}><span>{children.filter(isTicketComplete).length}/{children.length} tickets verified</span><Icon name="chevron" size={13}/></button>}
    {(ready || ticketComplete && task.stage !== 'complete') && <div className="card-actions"><button className="secondary-button small" onClick={onOpen}>View result</button>{ready && <button className="complete-button" disabled={busy} onClick={onComplete}><Icon name="check" size={15}/> Complete</button>}</div>}
    {ticketComplete && task.stage !== 'complete' && <div className="complete-note"><Icon name="check" size={14}/> Verified · no review needed</div>}
    {task.stage === 'backlog' && <button className="card-start" disabled={busy || !canStartTask(task)} onClick={onStart}><Icon name="play" size={14}/> Start task<Icon name="arrow" size={14}/></button>}
    {task.stage === 'cancelled' && <div className="card-actions">{!task.parentTaskId && <button className="secondary-button small" disabled={busy || task.archiveState === 'archiving'} onClick={onArchive}>{task.archiveState === 'archiving' ? 'Archiving…' : 'Archive task'}</button>}<button className="primary-button small" disabled={busy || !canStartTask(task)} onClick={onStart}><Icon name="play" size={14}/>{task.execution === 'running' ? 'Stopping…' : 'Restart task'}</button></div>}
    {recovery && !task.intervention && <button className="card-start" disabled={busy} onClick={onOpen}><Icon name="alert" size={14}/> Fix issue</button>}
    {task.stage === 'complete' && <div className="completion-outcome">
      <div className="complete-note"><Icon name="check" size={15}/> {commit ? 'Applied and verified' : 'Result accepted'}</div>
      {commit && <span title={commit}><Icon name="branch" size={14}/>{project.primaryBranch} · <code>{commit.slice(0, 8)}</code></span>}
      {passed > 0 && <span><Icon name="flask" size={14}/>{passed} {passed === 1 ? 'check' : 'checks'} passed</span>}
    </div>}
  </article>;
}
