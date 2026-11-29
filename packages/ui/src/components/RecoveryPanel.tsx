import React from 'react';
import type { RecoveryAction, Task } from '../../../contracts/src/index';
import { attentionType, recoverySummary, taskRecovery } from '../recovery';
import { AttentionBadge } from './AttentionBadge';
import { RecoveryActions } from './RecoveryActions';
import { Icon } from './primitives';

interface Props {
  task: Task;
  busy: boolean;
  onResolve: (action: RecoveryAction, instructions?: string) => void;
  onActivity: () => void;
}

export function RecoveryPanel({ task, busy, onResolve, onActivity }: Props) {
  const recovery = taskRecovery(task);
  const { headline, findings, issue, impact, state } = recoverySummary(task, recovery);
  const type = attentionType(task);
  const hasRepair = recovery.actions.includes('repair');
  const inactive = task.intervention?.kind === 'recovery' && !['blocked', 'failed', 'interrupted'].includes(task.execution);
  const reviewItems = recovery.reviewFinding?.items?.filter(item => item.status !== 'resolved');

  return <section className="recovery-panel" data-tone={type} aria-label="Fix task issue">
    <div className="recovery-layout">
      <div className="recovery-overview">
        <AttentionBadge type={type}/>
        <h2>What happened</h2>
        {findings.length > 1 ? <ul className="recovery-findings">{findings.map((finding, i) => <li key={i}>{finding}</li>)}</ul>
          : <p className="recovery-headline">{headline}</p>}
        <dl className="recovery-facts">
          <div><dt>Impact</dt><dd>{impact}</dd></div>
          <div><dt>State</dt><dd>{state}</dd></div>
        </dl>
      </div>
      <div className="recovery-next">
        <RecoveryActions key={task.intervention?.id} task={task} recovery={recovery} busy={busy || inactive} onResolve={onResolve}/>
      </div>
    </div>
    <details className="recovery-details">
      <summary>View technical details</summary>
      <div className="recovery-report">
        {!!reviewItems?.length && <div><h3>Blocking review findings</h3><ul>{reviewItems.map(item =>
          <li key={item.id}><strong>{item.id}</strong> · {item.issue}<p>{item.example}</p></li>)}</ul></div>}
        {issue !== recovery.details && <div><h3>Reported issue</h3><p>{issue}</p></div>}
        {recovery.guidance?.repairInstructions && <div><h3>Proposed repair</h3><p>{recovery.guidance.repairInstructions}</p></div>}
        <div><h3>Recorded failure</h3><pre>{recovery.details}</pre></div>
        {hasRepair && <p>Repair guidance goes to the worker and reviewer. Configured project checks still run.</p>}
        <button type="button" className="text-button" onClick={onActivity}>View verification and activity <Icon name="arrow" size={14}/></button>
      </div>
    </details>
  </section>;
}
