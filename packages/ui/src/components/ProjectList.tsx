import React, { useId, useRef, useState } from 'react';
import type { ProjectView } from '../../../contracts/src/index';
import { needsAnswer, needsRecovery } from '../model';
import '../project-list.css';

export function ProjectList({ projects, selectedId, busy, loading, onSelect, onReorder }: {
  projects: ProjectView[];
  selectedId: string;
  busy: boolean;
  loading: boolean;
  onSelect: (projectId: string) => void;
  onReorder: (projectId: string, beforeProjectId: string | null) => Promise<boolean>;
}) {
  const instructionsId = useId();
  const draggedId = useRef<string | null>(null);
  const suppressClick = useRef(false);
  const [dragging, setDragging] = useState<string | null>(null);
  // undefined means outside the list; null means after the last project.
  const [beforeId, setBeforeId] = useState<string | null | undefined>(undefined);
  const [announcement, setAnnouncement] = useState('');
  const canReorder = projects.length > 1 && !busy;

  function dropTarget(list: HTMLElement, clientY: number): string | null {
    for (const row of list.querySelectorAll<HTMLElement>('[data-project-id]')) {
      if (row.dataset.projectId === draggedId.current) continue;
      const bounds = row.getBoundingClientRect();
      if (clientY < bounds.top + bounds.height / 2) return row.dataset.projectId!;
    }
    return null;
  }
  function endDrag() {
    draggedId.current = null;
    setDragging(null);
    setBeforeId(undefined);
  }
  async function move(projectId: string, beforeProjectId: string | null) {
    const index = projects.findIndex(project => project.id === projectId);
    if (index < 0 || (projects[index + 1]?.id ?? null) === beforeProjectId) return;
    const name = projects[index].name;
    const saved = await onReorder(projectId, beforeProjectId);
    setAnnouncement(saved ? `${name} moved. Project order saved.` : 'Project order could not be saved. Try again.');
  }

  return <>
    <p id={instructionsId} className="project-list-sr-only">Drag to reorder projects, or hold Alt and press the up or down arrow key.</p>
    <nav aria-label="Projects" aria-busy={loading} className={`project-list${dragging ? ' is-reordering' : ''}`}
      onDragOver={event => {
        if (!draggedId.current || !canReorder) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        setBeforeId(dropTarget(event.currentTarget, event.clientY));
      }}
      onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setBeforeId(undefined);
      }}
      onDrop={event => {
        const projectId = draggedId.current;
        if (!projectId || !canReorder) { endDrag(); return; }
        event.preventDefault();
        const target = dropTarget(event.currentTarget, event.clientY);
        endDrag();
        void move(projectId, target);
      }}>
      {loading ? ['wide', 'short', 'medium'].map(width => (
        <div key={width} className={`project-skeleton-row ${width}`} aria-hidden="true">
          <span className="project-initial"/>
          <span className="project-skeleton-name"/>
        </div>
      )) : projects.map((project, index) => {
        const attention = project.tasks.filter(task => needsAnswer(task) || needsRecovery(task)).length;
        return <button key={project.id} type="button" data-project-id={project.id}
          className={`project-link${selectedId === project.id ? ' selected' : ''}${dragging === project.id ? ' is-dragging' : ''}${dragging && beforeId === project.id ? ' drop-before' : ''}${dragging && beforeId === null && index === projects.length - 1 ? ' drop-after' : ''}`}
          aria-current={selectedId === project.id ? 'page' : undefined}
          aria-describedby={projects.length > 1 ? instructionsId : undefined}
          aria-keyshortcuts={projects.length > 1 ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
          draggable={canReorder}
          onPointerDown={() => { suppressClick.current = false; }}
          onClick={event => { if (!suppressClick.current || event.detail === 0) onSelect(project.id); }}
          onDragStart={event => {
            if (!canReorder) { event.preventDefault(); return; }
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('application/x-bossbench-project', project.id);
            suppressClick.current = true;
            draggedId.current = project.id;
            setDragging(project.id);
            setAnnouncement(`Moving ${project.name}. Drop between projects to reorder. Press Escape to cancel.`);
          }}
          onDragEnd={() => {
            if (draggedId.current) setAnnouncement('Project move cancelled.');
            endDrag();
          }}
          onKeyDown={event => {
            if (!canReorder || !event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
            event.preventDefault();
            if (event.key === 'ArrowUp' && index > 0) void move(project.id, projects[index - 1].id);
            if (event.key === 'ArrowDown' && index < projects.length - 1) void move(project.id, projects[index + 2]?.id ?? null);
          }}>
          <span className="project-initial">{project.name.slice(0, 1).toUpperCase()}</span>
          <span className="project-name">{project.name}</span>
          {attention > 0 && <span className="attention-count">{attention}</span>}
          {projects.length > 1 && <span className="project-drag-handle" aria-hidden="true" title="Drag to reorder">
            <svg width="10" height="16" viewBox="0 0 10 16" fill="currentColor"><circle cx="3" cy="3" r="1"/><circle cx="7" cy="3" r="1"/><circle cx="3" cy="8" r="1"/><circle cx="7" cy="8" r="1"/><circle cx="3" cy="13" r="1"/><circle cx="7" cy="13" r="1"/></svg>
          </span>}
        </button>;
      })}
      {!loading && !projects.length && <p className="sidebar-empty">Your projects will appear here.</p>}
    </nav>
    <div className="project-list-sr-only" role="status">{loading ? 'Loading projects…' : announcement}</div>
  </>;
}
