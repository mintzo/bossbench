import React from 'react';
import type { ProjectView, Task } from '../../../contracts/src/index';
import { duration } from '../usage';
import { Icon } from './primitives';

const phases = ['Plan', 'Build', 'Verify', 'Review', 'Apply', 'Done'];
const phaseIndex = { backlog: -1, planning: 0, ready: 1, execution: 1, validation: 2, results: 3, applying: 4, complete: 5, cancelled: -1 };

export function ReviewLifecycle({ task }: { task: Task }) {
  const phase = phaseIndex[task.stage];
  if (phase < 0) return null;
  return <ol className="studio-lifecycle" aria-label="Task lifecycle">{phases.map((label, index) =>
    <li key={label} data-state={index < phase ? 'past' : index === phase ? 'active' : 'future'} aria-current={index === phase ? 'step' : undefined}>
      <i aria-hidden="true">{index < phase || (index === 5 && task.integration === 'applied') ? <Icon name="check" size={10}/> : null}</i>{label}
    </li>)}</ol>;
}

export function IntegrationSummary({ task, project, now }: { task: Task; project: ProjectView; now: number }) {
  const operation = task.operation;
  if (!operation || !['complete','applying'].includes(task.stage) || operation.resultId !== task.result?.id) return null;
  const done = task.stage === 'complete' && operation.status === 'applied';
  const written = done && !operation.appliedCommit && task.result?.sourceCommit === task.result?.baseCommit;
  const failure = operation.status === 'failed' || !!operation.error;
  const log = task.history.filter(event => event.at >= operation.requestedAt).slice(-3);
  const live = project.taskActivity?.[task.id]?.entries.findLast(entry => entry.role === 'integrator' && entry.status === 'running');
  return <section className="integration-summary" data-state={failure ? 'failed' : done ? 'done' : 'working'} aria-label="Integration">
    <div className="integration-intro"><span className="integration-icon"><Icon name={failure ? 'alert' : done ? 'check' : 'activity'} size={22}/></span>
      <div><h3>{failure ? 'Integration needs attention' : written ? 'Written result accepted' : done ? 'Changes applied' : operation.status === 'queued' ? 'Integration queued' : 'Integration worker is active'}</h3>
        <p>{failure ? operation.error : written ? 'The accepted deliverable is saved with this task.' : done ? <>Integrated into <code>{project.primaryBranch}</code>{operation.appliedCommit && <> at <code title={operation.appliedCommit}>{operation.appliedCommit.slice(0, 8)}</code></>}.</> :
          live?.label || (operation.status === 'applying' ? 'Publishing the verified changes.' : operation.status === 'queued' ? 'Waiting for an integration worker.' : 'Reconciling the revision with the target branch.')}</p>
      </div>
      {!done && !failure && <time aria-label="Integration elapsed time">{duration(Math.max(0, now - Date.parse(operation.requestedAt)))}</time>}
    </div>
    {!written && operation.checks.length > 0 && <details className="integration-checks"><summary>{operation.checks.filter(check => check.status === 'passed').length}/{operation.checks.length} integration checks passed</summary>
      {operation.checks.map((check, index) => <details key={index}><summary>{check.command} · {check.status}</summary><pre>{check.output || 'No output recorded.'}</pre></details>)}</details>}
    {!done && log.length > 0 && <ul>{log.map(entry => <li key={entry.id}><time>{new Date(entry.at).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})}</time>{entry.message}</li>)}</ul>}
  </section>;
}
