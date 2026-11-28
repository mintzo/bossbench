import React from 'react';
import type { BossExecutionEvent, ProjectView } from '../../../contracts/src/index';
import { taskStatus } from '../model';
import { Icon, type IconName } from './primitives';

export const executionLabels: Record<BossExecutionEvent['status'], string> = {
  'running': 'Running', 'succeeded': 'Completed', 'failed': 'Failed', 'awaiting-approval': 'Needs approval', 'declined': 'Declined', 'undone': 'Undone',
};
export const executionIcons: Record<BossExecutionEvent['status'], IconName> = {
  'running': 'activity', 'succeeded': 'check', 'failed': 'alert', 'awaiting-approval': 'clock', 'declined': 'close', 'undone': 'retry',
};

export function BossTaskLinks({ project, ids, onOpenTask }: { project: ProjectView; ids: string[]; onOpenTask: (id: string) => void }) {
  if (!ids.length) return null;
  return <div className="chat-task-links" aria-label="Linked tasks">{[...new Set(ids)].map(id => {
    const task = project.tasks.find(item => item.id === id);
    const archived = project.archives?.find(item => item.id === id);
    return <button key={id} disabled={!task} title={id} onClick={() => onOpenTask(id)}><Icon name="grid" size={14}/>
      <span><strong>{task?.title ?? archived?.title ?? 'Task unavailable'}</strong><small>{task ? taskStatus(task, project.tasks) : archived ? 'Archived · restore from Archived to open' : id}</small></span>{task && <Icon name="chevron" size={13}/>}
    </button>;
  })}</div>;
}

function ApprovalPreview({ event, project }: { event: BossExecutionEvent; project: ProjectView }) {
  const action = event.action;
  if (!action) return null;
  const title = (id: string) => project.tasks.find(task => task.id === id)?.title ?? id;
  const rows: [string, string][] = [];
  if (action.type === 'updateProjectRequirements') {
    rows.push(['Current requirements', event.previousRequirements || 'No saved requirements'], ['Proposed requirements', action.requirements]);
  } else if (action.type === 'updateTask') {
    if (action.title !== null) rows.push(['Proposed title', action.title]);
    if (action.description !== null) rows.push(['Proposed requirements', action.description]);
  } else if (action.type === 'createTask') {
    rows.push(['Task', action.title], ['Requirements', action.description], ['After creation', action.start ? 'Start work' : 'Add to backlog']);
  } else if (action.type === 'answerQuestion') {
    const intervention = project.tasks.find(task => task.id === action.taskId)?.intervention;
    if (intervention?.id === action.interventionId) rows.push(['Question', intervention.prompt]);
    rows.push(['Proposed answer', action.answer]);
  } else if (action.type === 'updateDependencies') {
    rows.push(['Proposed dependencies', action.dependsOn.map(title).join(', ') || 'None']);
  }
  if (!rows.length) return null;
  return <dl className="boss-approval-preview">{rows.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>;
}

export interface BossActionControls {
  onReviewActions?: (turnId: string, approve: boolean) => void;
  onOpenArchives?: () => void;
  onUndoAction?: (eventId: string) => void;
}
export function BossExecution({ events, pending, project, busy, onOpenTask, onReviewActions, onUndoAction, onOpenArchives }: BossActionControls & {
  events: BossExecutionEvent[]; pending: boolean; project: ProjectView; busy: boolean; onOpenTask: (id: string) => void;
}) {
  if (!events.length) return null;
  const waiting = events.filter(event => event.status === 'awaiting-approval');
  const complete = events.filter(event => event.status === 'succeeded').length;
  const inProgress = pending || waiting.length > 0 || events.some(event => event.status === 'running');
  return <details className="boss-execution" aria-label="Execution activity" open={inProgress}>
    <summary aria-disabled={inProgress || undefined} tabIndex={inProgress ? -1 : undefined} onClick={event => {
      if (inProgress) event.preventDefault();
    }}>
      <Icon name="terminal" size={14}/><strong>Execution activity</strong><small>{complete}/{events.length} completed</small>
      {!inProgress && <Icon name="chevron" size={13}/>}
    </summary>
    <ol>{events.map(event => {
      const revision = project.tasks.find(task => task.id === event.taskIds[0])?.revision;
      const undo = event.undo && event.status === 'succeeded' && revision === event.undo.revision;
      return <li key={event.id} data-execution-status={event.status} data-event-id={event.id} tabIndex={-1}>
        <span className="boss-execution-icon"><Icon name={executionIcons[event.status]} size={12}/></span><div>
          <div className="boss-event-name"><strong>{event.label}</strong><span>{executionLabels[event.status]}</span></div>
          {event.detail && <p>{event.detail}</p>}
          {event.status === 'awaiting-approval' && <ApprovalPreview event={event} project={project}/>}
          <BossTaskLinks ids={event.taskIds} project={project} onOpenTask={onOpenTask}/>
          {event.kind === 'archiveTask' && event.status === 'succeeded' && onOpenArchives && project.archives?.some(task => event.taskIds.includes(task.id)) &&
            <button className="text-button" onClick={onOpenArchives}>Review archived tasks<Icon name="arrow" size={12}/></button>}
          {undo && onUndoAction && <button className="text-button" disabled={busy} onClick={() => onUndoAction(event.id)}><Icon name="retry" size={12}/>Undo edit</button>}
        </div>
      </li>;
    })}</ol>
    {waiting.length > 0 && onReviewActions && <div className="boss-approval-buttons">
      <button disabled={busy} onClick={() => onReviewActions(waiting[0].turnId, false)}>Decline</button>
      <button className="primary-button" disabled={busy} onClick={() => onReviewActions(waiting[0].turnId, true)}>Approve {waiting.length === 1 ? 'action' : `${waiting.length} actions`}</button>
    </div>}
  </details>;
}
