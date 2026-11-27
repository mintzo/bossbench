import React from 'react';
import type { ProjectView } from '../../../contracts/src/index';
import { Icon, Modal } from './primitives';

export function ArchivePanel({ project, busy, isRestoring, onClose, onRestore, onExport }: { project: ProjectView; busy: boolean; isRestoring?: (taskId: string) => boolean; onClose: () => void; onRestore: (taskId: string) => Promise<boolean>; onExport?: () => void }) {
  return <Modal title="Archived tasks" onClose={onClose}><div className="modal-body"><p className="intro-copy">Archived tasks leave the active board. Their records and retained results remain recoverable from project history.</p>
    {project.archives?.length ? <div className="archive-list">{project.archives.filter(task => !task.parentTaskId || !project.archives?.some(parent => parent.id === task.parentTaskId)).map(task => <div key={task.id}><div><strong>{task.title}</strong><small>Archived {new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(task.archivedAt))}</small></div><button className="secondary-button small" disabled={busy || isRestoring?.(task.id)} onClick={() => void onRestore(task.id)}><Icon name="retry" size={13}/> {isRestoring?.(task.id) ? 'Restoring…' : 'Restore'}</button></div>)}</div> : <div className="archive-empty"><Icon name="folder" size={27}/><h3>No archived tasks</h3><p>Archive a task from its card’s ⋯ menu.</p></div>}
    {onExport && <div className="sample-option"><div><strong>Keep a portable copy</strong><p>Project exports include archived history and retained results.</p></div><button className="text-button" onClick={onExport} disabled={busy}>Export project <Icon name="arrow" size={14}/></button></div>}
  </div></Modal>;
}
