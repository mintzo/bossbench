import React from 'react';
import type { Task, TaskActivity } from '../../../contracts/src/index';
import { canComplete, canDragTask, canMoveToBacklog, isTicketComplete, isWaiting, latestUpdate, needsAttention, needsRecovery, providerNames, taskStatus, timeLabel } from '../model';
import { recoveryIssue, taskRecovery } from '../recovery';
import { Icon } from './primitives';
import { summarizeRuns } from '../usage';
import { TaskActivityPanel } from './TaskActivity';

export function TaskCard({ task, activity, busy, onOpen, onComplete, onStart, onMoveToBacklog, onRetry, onDrag, onDragEnd, onApprove, onRequestChanges, onArchive, children, expanded, onToggleChildren }: { task: Task; activity?: TaskActivity; busy: boolean; onOpen: () => void; onComplete: () => void; onStart: () => void; onMoveToBacklog: () => void; onRetry: () => void; onDrag: () => void; onDragEnd: () => void; onApprove: () => void; onRequestChanges: () => void; onArchive: () => void; children?: Task[]; expanded?: boolean; onToggleChildren?: () => void }) {
  const ready = canComplete(task), movable = canMoveToBacklog(task), issue = needsAttention(task);
  const ticketComplete = isTicketComplete(task), finished = ticketComplete || task.stage === 'complete';
  const draggable = !busy && canDragTask(task);
  const childrenNeedingAttention = children?.filter(needsAttention).length ?? 0;
  const usage = summarizeRuns([...task.runs, ...(children || []).flatMap(child => child.runs)]);
  return <article data-task-id={task.id} className={`task-card ${issue || childrenNeedingAttention ? 'needs-attention' : ''} ${finished ? 'completed-card' : ''}`} draggable={draggable} onDragStart={event => { if (!draggable) { event.preventDefault(); return; } event.dataTransfer.setData('text/plain', task.id); event.dataTransfer.effectAllowed = 'move'; onDrag(); }} onDragEnd={onDragEnd}>
    <div className="card-topline"><span className={`task-stage ${issue ? 'amber' : isWaiting(task, children) ? 'slate' : finished ? 'green' : 'blue'}`}>{taskStatus(task, children)}</span><span className="task-code">{task.id.slice(-6).toUpperCase()}</span>{(ready || movable || (!task.parentTaskId && ['complete', 'cancelled'].includes(task.stage))) && <details className="card-menu"><summary aria-label={`Actions for ${task.title}`}>•••</summary><div>{movable && <button disabled={busy} onClick={onMoveToBacklog}>Move to backlog</button>}{ready && <><button disabled={busy || task.decision === 'approved'} onClick={onApprove}>{task.decision === 'approved' ? 'Approved' : 'Approve only'}</button><button disabled={busy} onClick={onRequestChanges}>Request changes</button></>}{!task.parentTaskId && ['complete', 'cancelled'].includes(task.stage) && <button disabled={busy || task.archiveState === 'archiving'} onClick={onArchive}>Archive task</button>}</div></details>}</div>
    <button className="card-title" onClick={onOpen}>{task.title}</button><p className="card-summary">{task.result?.summary || task.plan?.summary || task.description}</p>
    {task.stage === 'applying' && task.execution === 'running' && !task.repair?.automatic && <div className="inline-progress"><span className="small-spinner"/> Applying accepted changes</div>}
    {issue && <button className="card-question" onClick={onOpen}><Icon name="chat" size={15}/><span>{needsRecovery(task) ? recoveryIssue(taskRecovery(task)) : task.intervention?.prompt || latestUpdate(task)}</span><Icon name="chevron" size={12}/></button>}
    {childrenNeedingAttention > 0 && <button className="card-question" onClick={onOpen}><Icon name="alert" size={15}/><span>{childrenNeedingAttention} {childrenNeedingAttention === 1 ? 'ticket needs' : 'tickets need'} your attention. Open to see what is needed.</span><Icon name="chevron" size={12}/></button>}
    {isWaiting(task, children) && <div className="card-waiting"><Icon name="clock" size={14}/><span>{task.waitingReason || (task.execution === 'queued' ? 'Queued for an available slot' : 'Waiting for prerequisite work')}</span></div>}
    {task.stage !== 'backlog' && <TaskActivityPanel task={task} tasks={children} activity={activity} compact/>}
    {!!task.dependsOn?.length && <button className="dependency-badge" onClick={onOpen}>{task.dependsOn.length} {task.dependsOn.length === 1 ? 'prerequisite' : 'prerequisites'}</button>}
    {!!children?.length && <button className="ticket-progress" onClick={onToggleChildren}><span>{children.filter(isTicketComplete).length}/{children.length} tickets complete</span><span>{expanded ? 'Hide tickets' : 'Show tickets'} <Icon name="chevron" size={11}/></span></button>}
    <div className="card-meta"><span className="agent-avatar"><Icon name={task.stage === 'planning' ? 'spark' : 'activity'} size={12}/></span><button className="card-config" onClick={onOpen} title={[providerNames[task.configuration.provider], task.configuration.model, task.configuration.effort].filter(Boolean).join(' · ')}>{task.stage === 'planning' ? 'Boss' : providerNames[task.configuration.provider]}{task.configurationMode === 'override' && <span> · custom</span>}</button><span className="card-time">{timeLabel(task.updatedAt)}</span></div>
    {usage.totalTokens !== undefined && <button className="card-usage" onClick={onOpen}>{usage.totalTokens.toLocaleString()} tokens{usage.tokenStatus === 'partial' ? ' · partial' : ''}</button>}
    {(ready || ticketComplete && task.stage !== 'complete') && <div className="card-actions"><button className="secondary-button small" onClick={onOpen}>View result</button>{ready && <button className="complete-button" disabled={busy} onClick={onComplete}><Icon name="check" size={15}/> Complete</button>}</div>}
    {ticketComplete && task.stage !== 'complete' && <div className="complete-note"><Icon name="check" size={14}/> Verified · no review needed</div>}
    {task.stage === 'backlog' && <button className="card-start" disabled={busy || task.execution === 'running'} onClick={onStart}><Icon name="play" size={14}/> Start task<Icon name="arrow" size={14}/></button>}
    {needsRecovery(task) && !task.intervention && <button className="card-start" disabled={busy} onClick={onOpen}><Icon name="alert" size={14}/> Fix issue</button>}
    {task.stage === 'complete' && <div className="complete-note"><Icon name="check" size={14}/> Applied and verified</div>}
  </article>;
}
