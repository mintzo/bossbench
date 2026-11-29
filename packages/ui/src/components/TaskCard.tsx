import React, { useEffect, useRef } from 'react';
import type { ProjectView, ProviderStatus, RecoveryAction, Task } from '../../../contracts/src/index';
import { canComplete, canDragTask, canMoveToBacklog, canStartTask, inProgressSince, isTicketComplete, isWaiting, needsAttention, providerNames, taskStatus, timeLabel } from '../model';
import { Icon } from './primitives';
import { currentAction, heartbeatMissing, isWorking, liveTask, taskConfiguration } from '../operations';
import { elapsedActivity } from './TaskActivity';
import { AgentBadge } from './AgentBadge';
import { LiveOperationDetails, OperationIdentity } from './ActiveOperation';
import { AttentionDecision } from './AttentionDecision';
import { AnimatedTaskCard } from './AnimatedTaskCard';
import { reassessingRepair } from '../recovery';

interface TaskCardProps {
  task: Task; project: ProjectView; children: Task[]; providers?: ProviderStatus[]; busy: boolean; archiving?: boolean; archiveError?: string; now: number; connected?: boolean;
  onAskBoss: () => void; onOpen: () => void; onOpenOverview?: () => void; onOpenActivity?: (taskId: string) => void; onComplete: () => void; onStart: () => void; onMoveToBacklog: () => void;
  onAnswer: (answer: string) => Promise<boolean>;
  onRecover: (action: RecoveryAction, instructions?: string) => Promise<boolean>;
  onDrag: () => void; onDragEnd: () => void; onApprove: () => void; onRequestChanges: () => void; onArchive: () => void;
}

export function TaskCard({ task, project, children, providers, busy, archiving: pendingArchive, archiveError, now, connected = true, onAskBoss, onOpen, onOpenOverview = onOpen, onOpenActivity = onOpen, onComplete, onStart, onMoveToBacklog, onAnswer, onRecover, onDrag, onDragEnd, onApprove, onRequestChanges, onArchive }: TaskCardProps) {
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
  const progressSince = inProgressSince(task, children, project.taskActivity?.[task.id]) ??
    (working ? focus.runs.findLast(run => run.status === 'running')?.startedAt : undefined);
  const configuration = taskConfiguration(focus, project);
  const reviewIssue = working && focus.repair?.reviewIssue;
  const reviewCount = focus.repair?.automatic && focus.automaticRepair?.review?.findings.length;
  const reviewLabel = focus.stage === 'validation' ? 'Checking review repair' : 'Review repair';
  const workingLabel = reassessingRepair(focus) ? 'Reassessing repair' : reviewIssue ? `${reviewLabel}${reviewCount ? ` ${reviewCount}` : ''}` : 'Working now';
  const status = stale ? 'Possibly stalled' : working ? connected ? workingLabel : 'Reconnecting' : ready ? 'Review ready' : taskStatus(task, children);
  const tone = issue || working && !live ? 'amber' : finished ? 'green' : working ? 'blue' : ready ? 'violet' : 'slate';
  const commit = task.operation?.appliedCommit;
  const checks = task.operation?.checks.length ? task.operation.checks : task.result?.checks;
  const passed = checks?.filter(check => check.status === 'passed').length ?? 0;
  const archivable = !task.parentTaskId;
  const archiving = pendingArchive || task.archiveState === 'archiving';
  const archiveDisabled = busy || archiving;
  const archiveLabel = archiving ? 'Archiving…' : (archiveError || task.archiveState === 'failed') ? 'Retry archive' : 'Archive task';
  const stopAndArchive = !archiving && (task.execution === 'running' || children.some(child => child.execution === 'running'));
  const archiveButton = archivable && <button type="button" className="secondary-button small" disabled={archiveDisabled} onClick={onArchive}>
    <Icon name="folder" size={14}/>{archiveLabel}
  </button>;
  const menu = (ready || movable || archivable) && <details className="card-menu" ref={menuRef} onClick={event => {
    const button = (event.target as Element).closest('button');
    if (button && !button.disabled) event.currentTarget.open = false;
  }}>
    <summary aria-label={`Actions for ${task.title}`}>•••</summary>
    <div>
      {movable && <button type="button" disabled={busy} onClick={onMoveToBacklog}><Icon name="retry" size={15}/> Move to backlog</button>}
      {ready && <>
        <button type="button" disabled={busy || task.decision === 'approved'} onClick={onApprove}><Icon name="check" size={15}/> {task.decision === 'approved' ? 'Approved' : 'Approve only'}</button>
        <button type="button" disabled={busy} onClick={onRequestChanges}><Icon name="chat" size={15}/> Request changes</button>
      </>}
      {archivable && <button type="button" disabled={archiveDisabled} onClick={onArchive}>
        <Icon name={stopAndArchive ? 'stop' : 'folder'} size={15}/> {stopAndArchive ? 'Stop and archive' : archiveLabel}
      </button>}
    </div>
  </details>;
  return <AnimatedTaskCard data-task-id={task.id} className={`task-card ${issue ? 'attention-card' : ''} ${issue || stale || childrenNeedingAttention ? 'needs-attention' : ''} ${finished ? 'completed-card' : ''} ${ready ? 'review-card' : ''} ${working ? 'operation-card' : ''} ${live ? 'working-card' : ''}`} onClick={event => {
    if (!(event.target as Element).closest('button, a, input, select, textarea, summary, .card-menu, .attention-reply')) onOpen();
  }} draggable={draggable} onDragStart={event => { if (!draggable) { event.preventDefault(); return; } event.dataTransfer.setData('text/plain', task.id); event.dataTransfer.effectAllowed = 'move'; onDrag(); }} onDragEnd={onDragEnd}>
    {archiving && !['cancelled', 'complete'].includes(task.stage) && <span className="task-stage" role="status">Archiving…</span>}
    {archiveError && <p className="detail-error" role="alert">{archiveError}</p>}
    {issue ? <AttentionDecision task={task} providerId={configuration.provider} now={now} busy={busy} menu={menu} onOpen={onOpen} onAnswer={onAnswer} onRecover={onRecover}/> : <>
      <div className="card-topline">
        <span className={`task-stage ${tone}`} data-working={live}>{live ? <span className="working-dot"/> : (working || finished || ready) && <Icon name={ready ? 'spark' : finished ? 'check' : 'alert'} size={13}/>} {status}</span>
        <span className="card-time">{progressSince ? <><Icon name="clock" size={13}/> {elapsedActivity(progressSince, now)}</> : timeLabel(task.updatedAt)}</span>
        {menu}
      </div>
      <button className="card-title" onClick={onOpen}>{task.title}</button>
      {reviewIssue && <p className="card-summary" title={reviewIssue}>{reviewIssue}</p>}
      {task.stage === 'backlog' && task.title !== task.description && <p className="card-summary">{task.description}</p>}
    </>}
    {childrenNeedingAttention > 0 && <button className="card-question" onClick={onOpenOverview}><Icon name="alert" size={15}/><span>{childrenNeedingAttention} {childrenNeedingAttention === 1 ? 'ticket needs' : 'tickets need'} your input</span><Icon name="chevron" size={12}/></button>}
    {waiting && !issue && <div className="card-waiting"><Icon name="clock" size={14}/><span>{task.waitingReason || (task.execution === 'queued' ? 'Queued for an available slot' : 'Waiting for prerequisite work')}</span></div>}
    {!issue && !finished && !working && <div className="card-meta">
      <AgentBadge configuration={configuration} providers={providers} custom={focus.configurationMode === 'override'} onClick={onOpen}/>
      <strong>{providerNames[configuration.provider]}</strong>
    </div>}
    {action && <>
      <OperationIdentity configuration={configuration} providers={providers} custom={focus.configurationMode === 'override'} role={focus.runs.findLast(run => run.status === 'running')?.role} onOpen={onOpen}/>
      <LiveOperationDetails task={focus} activity={activity} action={action} now={now} live={live} connected={connected} delegated={focus !== task} onOpenActivity={() => onOpenActivity(focus.id)}/>
    </>}
    {children.length > 0 && <button className="ticket-progress" onClick={onOpenOverview}><span>{children.filter(isTicketComplete).length}/{children.length} tickets verified</span><Icon name="chevron" size={13}/></button>}
    {(ready || ticketComplete && task.stage !== 'complete') && <div className="card-actions"><button className="secondary-button small" onClick={onOpen}>View result</button>{ready && <button className="complete-button" disabled={busy} onClick={onComplete}><Icon name="check" size={15}/> Complete</button>}</div>}
    {ticketComplete && task.stage !== 'complete' && <div className="complete-note"><Icon name="check" size={14}/> Verified · no review needed</div>}
    {task.stage === 'backlog' && <button className="card-start" disabled={busy || !canStartTask(task)} onClick={onStart}><Icon name="play" size={14}/> Start task<Icon name="arrow" size={14}/></button>}
    {task.stage === 'cancelled' && <div className="card-actions">{archiveButton}<button className="primary-button small" disabled={busy || !canStartTask(task)} onClick={onStart}><Icon name="play" size={14}/>{task.execution === 'running' ? 'Stopping…' : 'Restart task'}</button></div>}
    {task.stage === 'complete' && <>
      <div className="completion-outcome">
        <div className="complete-note"><Icon name="check" size={15}/> {commit ? 'Applied and verified' : 'Result accepted'}</div>
        {commit && <span title={commit}><Icon name="branch" size={14}/>{project.primaryBranch} · <code>{commit.slice(0, 8)}</code></span>}
        {passed > 0 && <span><Icon name="flask" size={14}/>{passed} {passed === 1 ? 'check' : 'checks'} passed</span>}
      </div>
      {archiveButton && <div className="card-actions completed-card-actions">{archiveButton}</div>}
    </>}
    <button type="button" className="card-ask-boss" onClick={onAskBoss}><Icon name="chat" size={14}/>Ask Boss</button>
  </AnimatedTaskCard>;
}
