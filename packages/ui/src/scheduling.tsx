import React, { useEffect, useState } from 'react';
import type { ProjectView, ProviderId, SchedulingSettings, Task } from '../../contracts/src/index';
import { canEditTaskScheduling, hasRunningTickets, parseResourceKeys, providerNames, taskStatus } from './model';

export function validScheduling(value: SchedulingSettings): boolean {
  const limit = (number: number) => Number.isInteger(number) && number >= 1 && number <= 32;
  return limit(value.projectLimit) && limit(value.globalLimit) && Object.values(value.providerLimits).every(limit);
}

export function TaskSchedulingFields({ tasks, taskId, dependsOn, resources, onDependencies, onResources }: {
  tasks: Task[]; taskId?: string; dependsOn: string[]; resources: string;
  onDependencies: (ids: string[]) => void; onResources: (value: string) => void;
}) {
  const candidates = tasks.filter(task => task.id !== taskId && (task.stage !== 'cancelled' || dependsOn.includes(task.id)));
  return <div className="task-scheduling-fields">
    <fieldset className="dependency-picker"><legend>Wait for other tasks</legend><p className="field-note">This work starts after the selected tasks are complete.</p>
      {candidates.length ? <div className="dependency-options">{candidates.map(task => <label key={task.id} className="dependency-option">
        <input type="checkbox" checked={dependsOn.includes(task.id)} onChange={event => onDependencies(event.target.checked ? [...dependsOn, task.id] : dependsOn.filter(value => value !== task.id))}/>
        <span>{task.title}</span><small className={task.stage === 'complete' ? 'dependency-complete' : ''}>{taskStatus(task, tasks)}</small>
      </label>)}</div> : <p className="scheduling-empty">No other tasks to wait for yet.</p>}
    </fieldset>
    <label className="resource-label">Shared resources <span>Optional</span><input value={resources} onChange={event => onResources(event.target.value)} placeholder="e.g. demo-database, shared-test-account" aria-describedby="resource-help"/></label>
    <p className="field-note" id="resource-help">Use the same name for anything tasks must take turns using. Separate names with commas. Tasks with a shared resource run one at a time in Bossbench.</p>
  </div>;
}

export function TaskSchedulingSection({ task, project, busy, onSave }: { task: Task; project: ProjectView; busy: boolean; onSave: (dependsOn: string[], resources: string[]) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [dependsOn, setDependsOn] = useState(task.dependsOn || []);
  const [resources, setResources] = useState((task.resources || []).join(', '));
  const editable = canEditTaskScheduling(task);
  useEffect(() => { if (!editable) setEditing(false); }, [editable]);
  useEffect(() => { if (!editing) { setDependsOn(task.dependsOn || []); setResources((task.resources || []).join(', ')); } }, [task.dependsOn, task.resources, editing]);
  const keys = parseResourceKeys(resources);
  const valid = keys.length <= 100 && keys.every(key => key.length <= 200) && dependsOn.length <= 100;
  return <section className="detail-section scheduling-section">
    <div className="section-heading"><h2>Timing & shared resources</h2>{editable && !editing && <button className="text-button" onClick={() => setEditing(true)}>Edit timing</button>}</div>
    {editing ? <><TaskSchedulingFields tasks={project.tasks} taskId={task.id} dependsOn={dependsOn} resources={resources} onDependencies={setDependsOn} onResources={setResources}/><div className="scheduling-actions"><button className="secondary-button small" onClick={() => setEditing(false)}>Cancel</button><button className="primary-button small" disabled={busy || !valid} onClick={async () => { if (await onSave(dependsOn, keys)) setEditing(false); }}>Save timing</button></div>{!valid && <p className="field-error">Use up to 100 dependencies or resource names. Each resource name can contain up to 200 characters.</p>}</> : <>
      {!hasRunningTickets(task, project.tasks) && task.waitingReason && <p className="waiting-detail"><span className="status-dot slate"/>{task.waitingReason}</p>}
      {!!task.dependsOn?.length ? <ul className="dependency-status-list">{task.dependsOn.map(dependencyId => { const dependency = project.tasks.find(candidate => candidate.id === dependencyId); return <li key={dependencyId}><span className={`status-dot ${dependency?.stage === 'complete' ? 'green' : 'slate'}`}/><span>{dependency?.title || 'Unavailable prerequisite'}</span><small>{dependency ? taskStatus(dependency, project.tasks) : 'Needs attention'}</small></li>; })}</ul> : <p className="scheduling-note">No prerequisite tasks.</p>}
      {!!task.resources?.length && <div className="resource-tags" aria-label="Shared resources">{task.resources.map(resource => <span key={resource}>{resource}</span>)}</div>}
      {!editable && <p className="field-note">Timing is fixed once a task’s first run starts.</p>}
    </>}
  </section>;
}

export function ConcurrencyFields({ value, onChange }: { value: SchedulingSettings; onChange: (value: SchedulingSettings) => void }) {
  return <section className="settings-section"><h3>Parallel work</h3><p className="intro-copy">Set how much your team can run at once. Lower limits queue new work; active work is allowed to finish.</p>
    <label className="limit-field"><span><strong>This project</strong><small>Maximum active jobs for this project.</small></span><input aria-label="Project concurrency limit" type="number" inputMode="numeric" min="1" max="32" value={value.projectLimit || ''} onChange={event => onChange({ ...value, projectLimit: Number(event.target.value) })}/></label>
    <div className="global-settings"><span className="scope-label">ALL PROJECTS ON THIS MAC</span><label className="limit-field"><span><strong>Total concurrency</strong><small>Shared across every open project.</small></span><input aria-label="Global concurrency limit" type="number" inputMode="numeric" min="1" max="32" value={value.globalLimit || ''} onChange={event => onChange({ ...value, globalLimit: Number(event.target.value) })}/></label>
      <h4>Optional limits per agent</h4><p className="field-note">Leave blank to use the total limit. Each limit is shared across projects.</p>
      {(['codex', 'claude', 'fake'] as ProviderId[]).map(provider => <label key={provider} className="limit-field compact"><span>{providerNames[provider]}</span><input aria-label={`${providerNames[provider]} concurrency limit`} type="number" inputMode="numeric" min="1" max="32" placeholder="No extra limit" value={value.providerLimits[provider] ?? ''} onChange={event => { const providerLimits = { ...value.providerLimits }; if (event.target.value === '') delete providerLimits[provider]; else providerLimits[provider] = Number(event.target.value); onChange({ ...value, providerLimits }); }}/></label>)}
    </div>
    {!validScheduling(value) && <p className="field-error">Concurrency limits must be whole numbers from 1 to 32.</p>}
  </section>;
}
